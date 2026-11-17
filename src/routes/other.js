const express = require('express');
const { pool, withTransaction } = require('../db');
const { err, AppError } = require('../errors');
const { authenticate, requirePermission } = require('../auth');
const { otherTask } = require('../dto');
const { parsePagination, requiredString, normalizeRfid } = require('../utils');
const { paginate, page, findLocation, logAction, queryOne } = require('../services/shared');

const router = express.Router();

const PICKING_SOURCES = ['TEMPORARY', 'INSPECTION', 'REPAIR', 'SCRAP', 'RETURN'];
const PUTAWAY_SOURCES = ['INSPECTION', 'REPAIR'];
const INVENTORY_TARGET = {
  TEMPORARY: '已备货',
  INSPECTION: '已送检',
  REPAIR: '已送修',
  SCRAP: '已报废',
  RETURN: '已退货'
};

const TASK_SQL = `
  SELECT ot.*,
         (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id) AS total_count,
         (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id AND l.completed_at IS NOT NULL) AS completed_count
    FROM other_tasks ot
   WHERE ot.warehouse_code = ? AND ot.task_kind = ?
   ORDER BY ot.source_date DESC, ot.source_no`;

const LINE_SQL = `
  SELECT otl.*, ot.source_ready, ot.closed_at,
         i.inventory_status, i.tool_condition, i.deleted_at,
         m.description AS material_description, m.unit
    FROM other_task_lines otl
    JOIN other_tasks ot ON ot.id = otl.task_id
    JOIN inventory i ON i.rfid = otl.rfid
    JOIN materials m ON m.code = i.material_code
   WHERE otl.task_id = ?
   ORDER BY otl.line_no`;

async function taskDetail(taskId, warehouseCode, taskKind, connection = pool) {
  const task = await queryOne(
    connection,
    `SELECT ot.*,
            (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id) AS total_count,
            (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id AND l.completed_at IS NOT NULL) AS completed_count
       FROM other_tasks ot
      WHERE ot.warehouse_code = ? AND ot.task_kind = ? AND ot.id = ?`,
    [warehouseCode, taskKind, taskId]
  );
  if (!task) throw err.notFound('未找到其他作业任务');
  const [lines] = await connection.query(LINE_SQL, [taskId]);
  return otherTask(task, lines);
}

async function findTask(connection, warehouseCode, taskKind, sourceType, sourceNo) {
  const task = await queryOne(
    connection,
    `SELECT ot.*,
            (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id) AS total_count,
            (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id AND l.completed_at IS NOT NULL) AS completed_count
       FROM other_tasks ot
      WHERE ot.warehouse_code = ? AND ot.task_kind = ?
        AND ot.source_type = ? AND ot.source_no = ? FOR UPDATE`,
    [warehouseCode, taskKind, sourceType, sourceNo]
  );
  if (!task) throw err.notFound('未找到其他作业任务');
  return task;
}

function validateItems(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw err.validation('items 不能为空');
  }
  const seen = new Set();
  return value.map((item, index) => {
    if (!item || typeof item !== 'object') throw err.validation(`items[${index}] 格式不合法`);
    const rfid = normalizeRfid(item.rfid, `items[${index}].rfid`);
    const location = requiredString(item.location, `items[${index}].location`, 64);
    if (seen.has(rfid)) throw err.validation('items 中 rfid 不能重复');
    seen.add(rfid);
    return { rfid, location };
  });
}

router.get('/other-picking-tasks', requirePermission('otherPicking.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const result = await paginate(pool, TASK_SQL, [req.auth.warehouseCode, 'PICKING'], paging);
  const items = [];
  for (const row of result.rows) {
    const [lines] = await pool.query(LINE_SQL, [row.id]);
    items.push(otherTask(row, lines));
  }
  res.json(page(items, paging, result.total));
});

router.post('/other-picking-tasks/confirm', requirePermission('otherPicking.write'), async (req, res) => {
  const body = req.body || {};
  const sourceNo = requiredString(body.sourceNo, 'sourceNo', 64);
  const sourceType = requiredString(body.sourceType, 'sourceType', 32);
  if (!PICKING_SOURCES.includes(sourceType)) throw err.unsupportedSource();
  if (!Array.isArray(body.rfids) || body.rfids.length === 0) throw err.validation('rfids 不能为空');
  const rfids = body.rfids.map((item) => normalizeRfid(item, 'rfids'));
  if (new Set(rfids).size !== rfids.length) throw err.validation('rfids 不能重复');

  const data = await withTransaction(async (connection) => {
    const task = await findTask(connection, req.auth.warehouseCode, 'PICKING', sourceType, sourceNo);
    if (task.closed_at) throw err.conflict('ORDER_CLOSED', '来源任务已关闭');
    if (!task.source_ready) {
      throw err.conflict('STATE_CONFLICT', '来源单据未就绪，不能执行其他拣选');
    }

    for (const rfid of rfids) {
      const line = await queryOne(
        connection,
        `SELECT otl.*, i.inventory_status, i.tool_condition, i.deleted_at
           FROM other_task_lines otl
           JOIN inventory i ON i.rfid = otl.rfid
          WHERE otl.task_id = ? AND otl.rfid = ? FOR UPDATE`,
        [task.id, rfid]
      );
      if (!line) throw new AppError(404, 'RFID_NOT_IN_ORDER', `RFID ${rfid} 不属于当前任务`);
      if (line.completed_at) continue;
      if (line.deleted_at || line.inventory_status !== '待拣选') {
        throw err.conflict('STATE_CONFLICT', `RFID ${rfid} 库存状态不允许拣选`);
      }
      if (sourceType === 'SCRAP' && line.tool_condition !== '坏件') {
        throw err.conflict('TOOL_BLOCKED', `RFID ${rfid} 不是坏件，不能执行报废出库`);
      }

      const [reservationRows] = await connection.query(
        'SELECT owner_kind, owner_order_no FROM inventory_reservations WHERE rfid = ?',
        [rfid]
      );
      const reservation = reservationRows[0];
      const allowed = sourceType === 'TEMPORARY'
        ? reservation && reservation.owner_kind === 'TEMPORARY' && reservation.owner_order_no === sourceNo
        : reservation && reservation.owner_kind === 'OTHER_PICKING' && reservation.owner_order_no === task.id;
      if (!allowed) throw err.conflict('RFID_RESERVED', `RFID ${rfid} 未被当前任务占用`);

      const logicalDelete = sourceType === 'SCRAP' || sourceType === 'RETURN';
      await connection.query(
        'UPDATE other_task_lines SET completed_at = UTC_TIMESTAMP(3), completed_by = ? WHERE task_id = ? AND line_no = ?',
        [req.auth.userId, task.id, line.line_no]
      );
      await connection.query(
        `UPDATE inventory
            SET inventory_status = ?, deleted_at = ?, updated_at = UTC_TIMESTAMP(3)
          WHERE rfid = ?`,
        [INVENTORY_TARGET[sourceType], logicalDelete ? new Date() : null, rfid]
      );
      if (sourceType !== 'TEMPORARY') {
        await connection.query(
          `DELETE FROM inventory_reservations
            WHERE rfid = ? AND owner_kind = 'OTHER_PICKING' AND owner_order_no = ?`,
          [rfid, task.id]
        );
      }
      await logAction(connection, req.auth, 'otherPicking', 'CONFIRM', {
        orderNo: sourceNo,
        lineNo: line.line_no,
        rfid,
        before: { inventoryStatus: line.inventory_status, completed: false },
        after: { inventoryStatus: INVENTORY_TARGET[sourceType], completed: true }
      });
    }

    return taskDetail(task.id, req.auth.warehouseCode, 'PICKING', connection);
  });

  res.json({ data });
});

router.get('/other-putaway-tasks', requirePermission('otherPutaway.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const result = await paginate(pool, TASK_SQL, [req.auth.warehouseCode, 'PUTAWAY'], paging);
  const items = [];
  for (const row of result.rows) {
    const [lines] = await pool.query(LINE_SQL, [row.id]);
    items.push(otherTask(row, lines));
  }
  res.json(page(items, paging, result.total));
});

router.post('/other-putaway-tasks/confirm', requirePermission('otherPutaway.write'), async (req, res) => {
  const body = req.body || {};
  const sourceNo = requiredString(body.sourceNo, 'sourceNo', 64);
  const sourceType = requiredString(body.sourceType, 'sourceType', 32);
  if (!PUTAWAY_SOURCES.includes(sourceType)) throw err.unsupportedSource();
  const items = validateItems(body.items);

  const data = await withTransaction(async (connection) => {
    const task = await findTask(connection, req.auth.warehouseCode, 'PUTAWAY', sourceType, sourceNo);
    if (task.closed_at) throw err.conflict('ORDER_CLOSED', '来源任务已关闭');
    if (!task.source_ready) {
      throw err.conflict('STATE_CONFLICT', '来源单据未就绪，不能执行其他上架');
    }

    for (const item of items) {
      const line = await queryOne(
        connection,
        `SELECT otl.*, i.inventory_status, i.tool_condition, i.deleted_at
           FROM other_task_lines otl
           JOIN inventory i ON i.rfid = otl.rfid
          WHERE otl.task_id = ? AND otl.rfid = ? FOR UPDATE`,
        [task.id, item.rfid]
      );
      if (!line) throw new AppError(404, 'RFID_NOT_IN_ORDER', `RFID ${item.rfid} 不属于当前任务`);
      if (line.completed_at) {
        if (line.actual_location === item.location) continue;
        throw err.conflict('STATE_CONFLICT', `RFID ${item.rfid} 已按其他货位完成上架`);
      }
      if (line.deleted_at || line.tool_condition !== '好件' || line.inventory_status !== '待上架') {
        throw err.conflict('TOOL_BLOCKED', `RFID ${item.rfid} 不满足普通上架条件`);
      }

      const location = await findLocation(connection, item.location, req.auth.warehouseCode);
      await connection.query(
        `UPDATE other_task_lines
            SET actual_location = ?, completed_at = UTC_TIMESTAMP(3), completed_by = ?
          WHERE task_id = ? AND line_no = ?`,
        [location, req.auth.userId, task.id, line.line_no]
      );
      await connection.query(
        `UPDATE inventory
            SET inventory_status = '在库', location_code = ?, updated_at = UTC_TIMESTAMP(3)
          WHERE rfid = ?`,
        [location, item.rfid]
      );
      await logAction(connection, req.auth, 'otherPutaway', 'CONFIRM', {
        orderNo: sourceNo,
        lineNo: line.line_no,
        rfid: item.rfid,
        before: { inventoryStatus: line.inventory_status, completed: false },
        after: { inventoryStatus: '在库', completed: true, location }
      });
    }

    return taskDetail(task.id, req.auth.warehouseCode, 'PUTAWAY', connection);
  });

  res.json({ data });
});

module.exports = router;

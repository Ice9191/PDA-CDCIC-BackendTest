const express = require('express');
const { pool, withTransaction } = require('../../db');
const { err } = require('../../errors');
const { sendSuccess } = require('../../response');
const { authenticate, requirePermission } = require('../../auth');
const { requiredInt, requiredString } = require('../../utils');
const { findLocation, logAction, queryOne } = require('../../services/shared');
const { formatTime, openPageResult, optionalString } = require('./common');

const router = express.Router();

const SOURCE_TYPES = ['TEMPORARY', 'INSPECTION', 'REPAIR', 'SCRAP', 'RETURN'];
const ORDER_STATUSES = ['PENDING', 'PARTIALLY', 'COMPLETED', 'CLOSED'];

const TASK_SQL = `
  SELECT ot.*,
         (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id) AS total_count,
         (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id AND l.completed_at IS NOT NULL) AS completed_count
    FROM other_tasks ot
   WHERE ot.warehouse_code = ? AND ot.task_kind = 'PUTAWAY'`;

const LINE_SQL = `
  SELECT otl.*, i.material_code AS item_code,
         COALESCE(m.description, '') AS description,
         COALESCE(m.unit, '') AS unit,
         i.inventory_status, i.tool_condition, i.deleted_at
    FROM other_task_lines otl
    JOIN inventory i ON i.rfid = otl.rfid
    JOIN materials m ON m.code = i.material_code
   WHERE otl.task_id = ?
   ORDER BY otl.line_no`;

function orderStatus(task) {
  if (task.closed_at) return 'CLOSED';
  const total = Number(task.total_count || 0);
  const done = Number(task.completed_count || 0);
  if (total && done === total) return 'COMPLETED';
  return done > 0 ? 'PARTIALLY' : 'PENDING';
}

function mapOrder(task, lines) {
  return {
    putawayOrderNo: String(task.id),
    upstreamType: String(task.source_type),
    upstreamNo: String(task.source_no),
    createdAt: formatTime(task.created_at),
    closed: Boolean(task.closed_at),
    details: lines.map((line) => ({
      lineNo: Number(line.line_no),
      rfid: String(line.rfid),
      itemCode: String(line.item_code),
      description: String(line.description),
      unit: String(line.unit),
      location: String(line.original_location || ''),
      actualLocation: String(line.actual_location || ''),
      status: line.completed_at ? 'COMPLETED' : 'PENDING'
    }))
  };
}

async function detail(connection, warehouseCode, orderNo) {
  const task = await queryOne(connection, `${TASK_SQL} AND ot.id = ?`, [warehouseCode, orderNo]);
  if (!task) throw err.notFound('未找到其他上架单');
  const [lines] = await connection.query(LINE_SQL, [task.id]);
  return mapOrder(task, lines);
}

async function loadOrders(warehouseCode) {
  const [tasks] = await pool.query(TASK_SQL, [warehouseCode]);
  const orders = [];
  for (const task of tasks) {
    const [lines] = await pool.query(LINE_SQL, [task.id]);
    orders.push({ order: mapOrder(task, lines), status: orderStatus(task), sortTime: formatTime(task.created_at) });
  }
  return orders;
}

function parseItems(value) {
  if (!Array.isArray(value) || value.length === 0) throw err.validation('items 不能为空');
  const seenLine = new Set();
  const seenRfid = new Set();
  return value.map((item, index) => {
    if (!item || typeof item !== 'object') throw err.validation(`items[${index}] 格式不合法`);
    const lineNo = requiredInt(item.lineNo, `items[${index}].lineNo`);
    const rfid = requiredString(item.rfid, `items[${index}].rfid`, 128);
    if (seenLine.has(lineNo) || seenRfid.has(rfid)) {
      throw err.validation('items 中行号或 RFID 不能重复');
    }
    seenLine.add(lineNo);
    seenRfid.add(rfid);
    return { lineNo, rfid };
  });
}

router.post('/other-putaway/order/query', authenticate, requirePermission('otherPutaway.read'), async (req, res) => {
  const body = req.body || {};
  const keyword = optionalString(body.keyword, 'keyword', 128);
  const status = optionalString(body.status, 'status', 32);
  const upstreamType = optionalString(body.upstreamType, 'upstreamType', 32);
  if (status && !ORDER_STATUSES.includes(status)) throw err.validation('status 取值不合法');
  if (upstreamType && !SOURCE_TYPES.includes(upstreamType)) throw err.validation('upstreamType 取值不合法');

  const needle = keyword ? keyword.toLowerCase() : null;
  const rows = (await loadOrders(req.auth.warehouseCode))
    .filter((entry) => {
      if (status && entry.status !== status) return false;
      if (upstreamType && entry.order.upstreamType !== upstreamType) return false;
      if (needle && ![entry.order.putawayOrderNo, entry.order.upstreamNo]
        .some((value) => value.toLowerCase().includes(needle))) return false;
      return true;
    })
    .sort((a, b) => b.sortTime.localeCompare(a.sortTime) ||
      a.order.putawayOrderNo.localeCompare(b.order.putawayOrderNo))
    .map((entry) => entry.order);

  return openPageResult(res, rows, body);
});

router.post('/other-putaway/order/detail/query', authenticate, requirePermission('otherPutaway.read'), async (req, res) => {
  const orderNo = requiredString((req.body || {}).orderNo, 'orderNo', 64);
  return sendSuccess(res, await detail(pool, req.auth.warehouseCode, orderNo), '成功');
});

router.post('/other-putaway/confirm', authenticate, requirePermission('otherPutaway.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const locationCode = requiredString(body.locationCode, 'locationCode', 64);
  const items = parseItems(body.items);

  const data = await withTransaction(async (connection) => {
    const task = await queryOne(
      connection,
      `SELECT * FROM other_tasks
        WHERE id = ? AND task_kind = 'PUTAWAY' AND warehouse_code = ? FOR UPDATE`,
      [orderNo, req.auth.warehouseCode]
    );
    if (!task) throw err.notFound('未找到其他上架单');
    if (task.closed_at) throw err.conflict('ORDER_CLOSED', '单据已关闭');
    if (!task.source_ready) throw err.conflict('STATE_CONFLICT', '来源单据尚未就绪，不能执行上架');

    for (const item of items) {
      const line = await queryOne(
        connection,
        `SELECT otl.*, i.inventory_status, i.tool_condition, i.deleted_at
           FROM other_task_lines otl
           JOIN inventory i ON i.rfid = otl.rfid
          WHERE otl.task_id = ? AND otl.line_no = ? AND otl.rfid = ? FOR UPDATE`,
        [task.id, item.lineNo, item.rfid]
      );
      if (!line) throw err.conflict('STATE_CONFLICT', '行号与 RFID 不匹配');
      if (line.completed_at) {
        if (line.actual_location === locationCode) continue;
        throw err.conflict('STATE_CONFLICT', `RFID ${item.rfid} 已按其他货位完成上架`);
      }
      if (line.deleted_at || line.tool_condition !== '好件' || line.inventory_status !== '待上架') {
        throw err.conflict('TOOL_BLOCKED', `RFID ${item.rfid} 不满足普通上架条件`);
      }

      const location = await findLocation(connection, locationCode, req.auth.warehouseCode);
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
        orderNo: task.id,
        lineNo: line.line_no,
        rfid: item.rfid,
        before: { inventoryStatus: line.inventory_status, completed: false },
        after: { inventoryStatus: '在库', completed: true, location }
      });
    }
    return detail(connection, req.auth.warehouseCode, orderNo);
  });

  return sendSuccess(res, data, '成功');
});

module.exports = router;

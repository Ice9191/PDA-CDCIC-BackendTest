const express = require('express');
const { pool, withTransaction } = require('../../db');
const { err } = require('../../errors');
const { sendSuccess } = require('../../response');
const { authenticate, requirePermission } = require('../../auth');
const { requiredString } = require('../../utils');
const { logAction, queryOne } = require('../../services/shared');
const { formatDay, formatTime, openPageResult, optionalString } = require('./common');

const router = express.Router();

const SOURCE_TYPES = ['TEMPORARY', 'INSPECTION', 'REPAIR', 'SCRAP', 'RETURN'];
const ORDER_STATUSES = ['PENDING', 'PARTIALLY', 'COMPLETED', 'CLOSED'];
const INVENTORY_TARGET = {
  TEMPORARY: '已备货',
  INSPECTION: '已送检',
  REPAIR: '已送修',
  SCRAP: '已报废',
  RETURN: '已退货'
};

const TASK_SQL = `
  SELECT ot.*,
         COALESCE(tbo.workshop, '') AS workshop,
         COALESCE(tbo.team, '') AS work_group,
         (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id) AS total_count,
         (SELECT COUNT(*) FROM other_task_lines l WHERE l.task_id = ot.id AND l.completed_at IS NOT NULL) AS completed_count
    FROM other_tasks ot
    LEFT JOIN temp_borrow_orders tbo
           ON ot.source_type = 'TEMPORARY' AND tbo.order_no = ot.source_no
   WHERE ot.warehouse_code = ? AND ot.task_kind = 'PICKING'`;

const LINE_SQL = `
  SELECT otl.*, i.material_code AS item_code,
         COALESCE(m.description, '') AS description,
         COALESCE(m.unit, '') AS unit,
         i.batch_no,
         COALESCE(w.name, otl.warehouse_code) AS warehouse_name,
         i.inventory_status, i.tool_condition, i.deleted_at
    FROM other_task_lines otl
    JOIN inventory i ON i.rfid = otl.rfid
    JOIN materials m ON m.code = i.material_code
    LEFT JOIN warehouses w ON w.code = i.warehouse_code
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
    pickingOrderNo: String(task.id),
    upstreamType: String(task.source_type),
    upstreamNo: String(task.source_no),
    workshop: String(task.workshop || ''),
    workGroup: String(task.work_group || ''),
    plannedDate: formatDay(task.source_date),
    closed: Boolean(task.closed_at),
    details: lines.map((line) => ({
      lineNo: Number(line.line_no),
      rfid: String(line.rfid),
      itemCode: String(line.item_code),
      description: String(line.description),
      unit: String(line.unit),
      batchNo: String(line.batch_no || ''),
      warehouse: String(line.warehouse_name || ''),
      location: String(line.original_location || ''),
      status: line.completed_at ? 'PICKED' : 'UNPICKED'
    }))
  };
}

async function detail(connection, warehouseCode, orderNo) {
  const task = await queryOne(
    connection,
    `${TASK_SQL} AND ot.id = ?`,
    [warehouseCode, orderNo]
  );
  if (!task) throw err.notFound('未找到其他拣选单');
  const [lines] = await connection.query(LINE_SQL, [task.id]);
  return mapOrder(task, lines);
}

async function loadOrders(warehouseCode) {
  const [tasks] = await pool.query(TASK_SQL, [warehouseCode]);
  const orders = [];
  for (const task of tasks) {
    const [lines] = await pool.query(LINE_SQL, [task.id]);
    orders.push({ order: mapOrder(task, lines), status: orderStatus(task), sortTime: formatTime(task.source_date) });
  }
  return orders;
}

router.post('/other-picking/order/query', authenticate, requirePermission('otherPicking.read'), async (req, res) => {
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
      if (needle && ![entry.order.pickingOrderNo, entry.order.upstreamNo]
        .some((value) => value.toLowerCase().includes(needle))) return false;
      return true;
    })
    .sort((a, b) => b.sortTime.localeCompare(a.sortTime) ||
      a.order.pickingOrderNo.localeCompare(b.order.pickingOrderNo))
    .map((entry) => entry.order);

  return openPageResult(res, rows, body);
});

router.post('/other-picking/order/detail/query', authenticate, requirePermission('otherPicking.read'), async (req, res) => {
  const orderNo = requiredString((req.body || {}).orderNo, 'orderNo', 64);
  return sendSuccess(res, await detail(pool, req.auth.warehouseCode, orderNo), '成功');
});

router.post('/other-picking/confirm', authenticate, requirePermission('otherPicking.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  if (!Array.isArray(body.rfids) || body.rfids.length === 0) {
    throw err.validation('rfids 不能为空');
  }
  const rfids = body.rfids.map((value, index) => requiredString(value, `rfids[${index}]`, 128));
  if (new Set(rfids).size !== rfids.length) throw err.validation('rfids 不能重复');

  const data = await withTransaction(async (connection) => {
    const task = await queryOne(
      connection,
      `SELECT * FROM other_tasks
        WHERE id = ? AND task_kind = 'PICKING' AND warehouse_code = ? FOR UPDATE`,
      [orderNo, req.auth.warehouseCode]
    );
    if (!task) throw err.notFound('未找到其他拣选单');
    if (task.closed_at) throw err.conflict('ORDER_CLOSED', '单据已关闭');
    if (!task.source_ready) throw err.conflict('STATE_CONFLICT', '来源单据尚未就绪，不能执行拣选');

    for (const rfid of rfids) {
      const line = await queryOne(
        connection,
        `SELECT otl.*, i.inventory_status, i.tool_condition, i.deleted_at
           FROM other_task_lines otl
           JOIN inventory i ON i.rfid = otl.rfid
          WHERE otl.task_id = ? AND otl.rfid = ? FOR UPDATE`,
        [task.id, rfid]
      );
      if (!line) throw err.conflict('STATE_CONFLICT', `RFID ${rfid} 不属于当前拣选单`);
      if (line.completed_at) continue;
      if (line.deleted_at || line.inventory_status !== '待拣选') {
        throw err.conflict('STATE_CONFLICT', `RFID ${rfid} 库存状态不允许拣选`);
      }
      if (task.source_type === 'SCRAP' && line.tool_condition !== '坏件') {
        throw err.conflict('TOOL_BLOCKED', `RFID ${rfid} 不是坏件，不能执行报废出库`);
      }

      const [reservationRows] = await connection.query(
        'SELECT owner_kind, owner_order_no FROM inventory_reservations WHERE rfid = ?',
        [rfid]
      );
      const reservation = reservationRows[0];
      const allowed = task.source_type === 'TEMPORARY'
        ? reservation && reservation.owner_kind === 'TEMPORARY' && reservation.owner_order_no === task.source_no
        : reservation && reservation.owner_kind === 'OTHER_PICKING' && reservation.owner_order_no === task.id;
      if (!allowed) throw err.conflict('RFID_RESERVED', `RFID ${rfid} 未被当前单据占用`);

      const logicalDelete = task.source_type === 'SCRAP' || task.source_type === 'RETURN';
      await connection.query(
        'UPDATE other_task_lines SET completed_at = UTC_TIMESTAMP(3), completed_by = ? WHERE task_id = ? AND line_no = ?',
        [req.auth.userId, task.id, line.line_no]
      );
      await connection.query(
        `UPDATE inventory
            SET inventory_status = ?, deleted_at = ?, updated_at = UTC_TIMESTAMP(3)
          WHERE rfid = ?`,
        [INVENTORY_TARGET[task.source_type], logicalDelete ? new Date() : null, rfid]
      );
      if (task.source_type !== 'TEMPORARY') {
        await connection.query(
          `DELETE FROM inventory_reservations
            WHERE rfid = ? AND owner_kind = 'OTHER_PICKING' AND owner_order_no = ?`,
          [rfid, task.id]
        );
      }
      await logAction(connection, req.auth, 'otherPicking', 'CONFIRM', {
        orderNo: task.id,
        lineNo: line.line_no,
        rfid,
        before: { inventoryStatus: line.inventory_status, completed: false },
        after: { inventoryStatus: INVENTORY_TARGET[task.source_type], completed: true }
      });
    }
    return detail(connection, req.auth.warehouseCode, orderNo);
  });

  return sendSuccess(res, data, '成功');
});

module.exports = router;

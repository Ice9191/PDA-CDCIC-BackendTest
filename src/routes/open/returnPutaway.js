const express = require('express');
const { pool, withTransaction } = require('../../db');
const { err } = require('../../errors');
const { sendSuccess } = require('../../response');
const { authenticate, requirePermission } = require('../../auth');
const { requiredInt, requiredString } = require('../../utils');
const { findLocation, logAction, queryOne } = require('../../services/shared');
const { formatTime, openPageResult, optionalString } = require('./common');

const router = express.Router();

const ORDER_STATUSES = ['PENDING', 'PARTIALLY', 'COMPLETED'];

const ORDER_SQL = `
  SELECT po.order_no, po.return_order_no, po.status, po.warehouse_code, po.created_at,
         COALESCE(bo.work_order_no, '') AS work_order_no,
         COALESCE(creator.name, '') AS created_by_name,
         COALESCE(putaway_user.name, '') AS putaway_by_name,
         (SELECT MAX(pl.putaway_at) FROM putaway_lines pl WHERE pl.order_no = po.order_no) AS last_putaway_at,
         (SELECT pl.recommended_location FROM putaway_lines pl WHERE pl.order_no = po.order_no ORDER BY pl.line_no LIMIT 1) AS location
    FROM putaway_orders po
    JOIN return_orders rt ON rt.order_no = po.return_order_no
    LEFT JOIN borrow_orders bo ON bo.order_no = rt.borrow_order_no
    LEFT JOIN users creator ON creator.id = po.created_by
    LEFT JOIN users putaway_user
           ON putaway_user.id = (SELECT pl.putaway_by
                                   FROM putaway_lines pl
                                  WHERE pl.order_no = po.order_no AND pl.putaway_at IS NOT NULL
                                  ORDER BY pl.putaway_at DESC, pl.line_no DESC
                                  LIMIT 1)
   WHERE po.warehouse_code = ? AND po.origin_kind = 'WORKORDER_RETURN'`;

const LINE_SQL = `
  SELECT pl.*, i.material_code AS item_code,
         COALESCE(m.description, '') AS description,
         COALESCE(m.unit, '') AS unit,
         i.inventory_status, i.tool_condition, i.deleted_at,
         i.next_inspection_date, m.requires_inspection,
         COALESCE(creator.name, '') AS created_by_name,
         COALESCE(putaway_user.name, '') AS updated_by_name
    FROM putaway_lines pl
    JOIN putaway_orders po ON po.order_no = pl.order_no
    JOIN inventory i ON i.rfid = pl.rfid
    JOIN materials m ON m.code = i.material_code
    LEFT JOIN users creator ON creator.id = po.created_by
    LEFT JOIN users putaway_user ON putaway_user.id = pl.putaway_by
   WHERE pl.order_no = ?
   ORDER BY pl.line_no`;

function detailStatus(row) {
  if (row.actual_location) return 'COMPLETED';
  if (row.tool_condition !== '好件') return 'DAMAGED';
  if (row.requires_inspection && row.next_inspection_date) return 'PENDING_INSPECTION';
  return 'PENDING';
}

function orderStatus(details) {
  const completed = details.filter((item) => item.status === 'COMPLETED').length;
  if (details.length && completed === details.length) return 'COMPLETED';
  return completed > 0 ? 'PARTIALLY' : 'PENDING';
}

function mapOrder(order, lines) {
  const details = lines.map((row) => ({
    orderNo: String(row.order_no),
    lineNo: Number(row.line_no),
    rfid: String(row.rfid),
    itemCode: String(row.item_code),
    description: String(row.description),
    unit: String(row.unit),
    createdBy: String(row.created_by_name || ''),
    createdAt: formatTime(order.created_at),
    updatedBy: String(row.updated_by_name || ''),
    updatedAt: formatTime(row.putaway_at),
    actualLocation: String(row.actual_location || ''),
    status: detailStatus(row)
  }));
  const createdAt = formatTime(order.created_at);
  const putawayAt = formatTime(order.last_putaway_at);
  return {
    orderNo: String(order.order_no),
    returnOrderNo: String(order.return_order_no),
    workOrderNo: String(order.work_order_no || ''),
    createdBy: String(order.created_by_name || ''),
    createdAt,
    updatedBy: String(order.putaway_by_name || order.created_by_name || ''),
    updatedAt: putawayAt || createdAt,
    putawayBy: String(order.putaway_by_name || ''),
    putawayAt,
    location: String(order.location || ''),
    status: orderStatus(details),
    details
  };
}

async function detail(connection, warehouseCode, orderNo) {
  const order = await queryOne(connection, `${ORDER_SQL} AND po.order_no = ?`, [warehouseCode, orderNo]);
  if (!order) throw err.notFound('未找到归还上架单');
  const [lines] = await connection.query(LINE_SQL, [orderNo]);
  return mapOrder(order, lines);
}

async function loadOrders(warehouseCode) {
  const [orders] = await pool.query(ORDER_SQL, [warehouseCode]);
  const result = [];
  for (const order of orders) {
    const [lines] = await pool.query(LINE_SQL, [order.order_no]);
    const mapped = mapOrder(order, lines);
    result.push({ order: mapped, sortTime: mapped.updatedAt });
  }
  return result;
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

router.post('/return/order/query', authenticate, requirePermission('returns.read'), async (req, res) => {
  const body = req.body || {};
  const keyword = optionalString(body.keyword, 'keyword', 128);
  const status = optionalString(body.status, 'status', 32);
  if (status && !ORDER_STATUSES.includes(status)) throw err.validation('status 取值不合法');

  const needle = keyword ? keyword.toLowerCase() : null;
  const rows = (await loadOrders(req.auth.warehouseCode))
    .filter((entry) => {
      if (status && entry.order.status !== status) return false;
      if (needle && ![entry.order.orderNo, entry.order.returnOrderNo]
        .some((value) => value.toLowerCase().includes(needle))) return false;
      return true;
    })
    .sort((a, b) => b.sortTime.localeCompare(a.sortTime) ||
      a.order.orderNo.localeCompare(b.order.orderNo))
    .map((entry) => entry.order);

  return openPageResult(res, rows, body);
});

router.post('/return/order/detail/query', authenticate, requirePermission('returns.read'), async (req, res) => {
  const orderNo = requiredString((req.body || {}).orderNo, 'orderNo', 64);
  return sendSuccess(res, await detail(pool, req.auth.warehouseCode, orderNo), '成功');
});

router.post('/return/confirm', authenticate, requirePermission('returns.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const locationCode = requiredString(body.locationCode, 'locationCode', 64);
  const items = parseItems(body.items);

  const data = await withTransaction(async (connection) => {
    const order = await queryOne(
      connection,
      `SELECT * FROM putaway_orders
        WHERE order_no = ? AND warehouse_code = ? AND origin_kind = 'WORKORDER_RETURN' FOR UPDATE`,
      [orderNo, req.auth.warehouseCode]
    );
    if (!order) throw err.notFound('未找到归还上架单');

    for (const item of items) {
      const line = await queryOne(
        connection,
        `SELECT pl.*, i.inventory_status, i.tool_condition, i.deleted_at,
                i.next_inspection_date, m.requires_inspection,
                i.material_code, i.batch_no
           FROM putaway_lines pl
           JOIN inventory i ON i.rfid = pl.rfid
           JOIN materials m ON m.code = i.material_code
          WHERE pl.order_no = ? AND pl.line_no = ? AND pl.rfid = ? FOR UPDATE`,
        [orderNo, item.lineNo, item.rfid]
      );
      if (!line) throw err.conflict('STATE_CONFLICT', '行号与 RFID 不匹配');
      if (line.actual_location) {
        if (line.actual_location === locationCode) continue;
        throw err.conflict('STATE_CONFLICT', `RFID ${item.rfid} 已按其他货位完成上架`);
      }
      if (line.tool_condition !== '好件') {
        throw err.conflict('TOOL_BLOCKED', `RFID ${item.rfid} 为损坏件，不可上架`);
      }
      if (line.requires_inspection && line.next_inspection_date) {
        throw err.conflict('TOOL_BLOCKED', `RFID ${item.rfid} 已安排送检，不可上架`);
      }
      if (line.return_order_no !== order.return_order_no || !line.return_line_no) {
        throw err.conflict('STATE_CONFLICT', '本件不属于当前关联归还单');
      }
      const returnLine = await queryOne(
        connection,
        'SELECT loan_id FROM return_lines WHERE order_no = ? AND line_no = ? AND rfid = ?',
        [line.return_order_no, line.return_line_no, item.rfid]
      );
      if (!returnLine) throw err.conflict('STATE_CONFLICT', '来源归还行不存在');
      if (line.deleted_at || line.inventory_status !== '待上架') {
        throw err.conflict('STATE_CONFLICT', `RFID ${item.rfid} 库存状态不允许上架`);
      }

      const location = await findLocation(connection, locationCode, req.auth.warehouseCode);
      await connection.query(
        `UPDATE putaway_lines
            SET actual_location = ?, putaway_at = UTC_TIMESTAMP(3), putaway_by = ?
          WHERE order_no = ? AND line_no = ? AND rfid = ?`,
        [location, req.auth.userId, orderNo, item.lineNo, item.rfid]
      );
      await connection.query(
        `UPDATE inventory
            SET inventory_status = '在库', location_code = ?, updated_at = UTC_TIMESTAMP(3)
          WHERE rfid = ?`,
        [location, item.rfid]
      );
      await logAction(connection, req.auth, 'returnPutaway', 'CONFIRM', {
        orderNo,
        lineNo: item.lineNo,
        rfid: item.rfid,
        before: { inventoryStatus: line.inventory_status, completed: false },
        after: { inventoryStatus: '在库', completed: true, location }
      });
    }

    const [[summary]] = await connection.query(
      `SELECT COUNT(*) AS total, SUM(actual_location IS NOT NULL) AS done
         FROM putaway_lines WHERE order_no = ?`,
      [orderNo]
    );
    const done = Number(summary.done || 0);
    const total = Number(summary.total || 0);
    const status = done === total ? '已上架' : done === 0 ? '待上架' : '部分上架';
    await connection.query('UPDATE putaway_orders SET status = ? WHERE order_no = ?', [status, orderNo]);

    return detail(connection, req.auth.warehouseCode, orderNo);
  });

  return sendSuccess(res, data, '成功');
});

module.exports = router;

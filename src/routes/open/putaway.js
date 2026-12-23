const express = require('express');
const { pool, withTransaction } = require('../../db');
const { err, AppError } = require('../../errors');
const { sendSuccess } = require('../../response');
const { authenticate, requirePermission } = require('../../auth');
const { findLocation, logAction, queryOne } = require('../../services/shared');
const { str, nullable, formatDate, overdueDays, requiredString, normalizeRfid } = require('../../utils');
const vendorMock = require('../../mock/toolLibrary');
const {
  DOC_TO_DB_STATUS,
  DB_TO_DOC_STATUS,
  STOCK_SQL,
  ALARM_SQL,
  ALARM_TYPES,
  BIZ_TYPES,
  GATE_RESULTS,
  TRACE_EVENTS,
  HANDLE_STATUS_CONDITIONS,
  PUTAWAY_STATUSES,
  PUTAWAY_ORDER_SQL,
  PUTAWAY_LINE_SQL,
  optionalString,
  parsePageNo,
  parsePageSize,
  parseTime,
  formatDateTime,
  formatCheckCycle,
  formatNextCheckDate,
  materialDescription,
  openStockDetail,
  mapAlarmHandleStatus,
  openAlarmDetail,
  escapeLike,
  openPutawayOrderRow,
  openPutawayLineStatus,
  openPutawayLineRow,
  vendorValidation,
  vendorBody,
  vendorArray,
  vendorString,
  vendorMaterialCode,
  vendorQty,
  timeRange,
  timeMatch,
  pageResult,
} = require('./common');

const router = express.Router();

router.post('/toolLib/putaway/query', async (req, res) => {
  const body = req.body || {};
  const pageNo = parsePageNo(body.pageNo);
  const pageSize = parsePageSize(body.pageSize);

  const keyword = optionalString(body.keyword, 'keyword', 128);
  const status = optionalString(body.status, 'status', 32);
  if (status && !PUTAWAY_STATUSES.includes(status)) {
    throw err.validation('status 取值不合法');
  }

  const conditions = [];
  const params = [];

  if (keyword) {
    const like = `%${escapeLike(keyword)}%`;
    conditions.push("(po.order_no LIKE ? OR IFNULL(po.inbound_order_no, '') LIKE ? OR IFNULL(w.name, '') LIKE ?)");
    params.push(like, like, like);
  }
  if (status) {
    conditions.push('po.status = ?');
    params.push(status);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : 'WHERE 1 = 1';
  const sql = PUTAWAY_ORDER_SQL.replace('WHERE 1 = 1', where);
  const [dbRows] = await pool.query(sql, params);

  const byOrderNo = new Map(dbRows.map((row) => [str(row.order_no), openPutawayOrderRow(row)]));
  for (const row of vendorMock.putawayOrders()) {
    if (!byOrderNo.has(row.orderNo)) byOrderNo.set(row.orderNo, row);
  }

  const needle = keyword ? keyword.toLowerCase() : null;
  const rows = [...byOrderNo.values()].filter((row) => {
    if (row.status === '异常') return false;
    if (status && row.status !== status) return false;
    if (needle && ![row.orderNo, row.inboundOrderNo, row.warehouse]
      .some((value) => str(value).toLowerCase().includes(needle))) return false;
    return true;
  });
  rows.sort((a, b) => str(a.orderNo).localeCompare(str(b.orderNo)));

  const offset = (pageNo - 1) * pageSize;
  return sendSuccess(res, {
    pageNo,
    pageSize,
    total: rows.length,
    rows: rows.slice(offset, offset + pageSize)
  }, 'success');
});

router.post('/toolLib/putaway/detail/query', async (req, res) => {
  const body = req.body || {};
  const orderNo = optionalString(body.orderNo, 'orderNo', 64);
  if (!orderNo) throw err.validation('orderNo 不能为空');

  const pageNo = parsePageNo(body.pageNo);
  const rawPageSize = body.pageSize === undefined || body.pageSize === null || body.pageSize === ''
    ? 100
    : body.pageSize;
  const pageSize = parsePageSize(rawPageSize);

  const [dbRows] = await pool.query(PUTAWAY_LINE_SQL, [orderNo]);
  const rows = dbRows.map(openPutawayLineRow).concat(vendorMock.putawayLines(orderNo));
  const offset = (pageNo - 1) * pageSize;

  return sendSuccess(res, {
    pageNo,
    pageSize,
    total: rows.length,
    rows: rows.slice(offset, offset + pageSize)
  }, 'success');
});

function canonicalPutawayLineNo(lineNo) {
  return /^\d+$/.test(lineNo) ? String(Number(lineNo)) : lineNo;
}

function parsePutawayConfirmBody(body) {
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const location = requiredString(body.location, 'location', 64);
  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw err.validation('提交明细不能为空');
  }
  if (body.items.length > 200) {
    throw err.validation('单次提交明细不能超过 200 条');
  }

  const seen = new Set();
  const items = body.items.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw err.validation(`items[${index}] 必须为对象`);
    }
    const lineNo = requiredString(item.lineNo, `items[${index}].lineNo`, 64);
    const rfid = normalizeRfid(item.rfid, `items[${index}].rfid`);
    const key = canonicalPutawayLineNo(lineNo);
    if (seen.has(key)) throw err.validation('提交明细中存在重复的上架行号');
    seen.add(key);
    return { lineNo, rfid, key };
  });
  return { orderNo, location, items };
}

async function preparePutawayConfirm(auth, orderNo, location) {
  const order = await queryOne(pool, 'SELECT * FROM putaway_orders WHERE order_no = ?', [orderNo]);
  if (!order) throw err.notFound('未找到上架单');
  if (order.warehouse_code !== auth.warehouseCode) {
    throw err.forbidden('上架单不属于当前授权仓库');
  }
  if (order.status === '异常') {
    throw err.conflict('ORDER_CLOSED', '异常单据不能上架');
  }
  await findLocation(pool, location, auth.warehouseCode);
}

async function confirmPutawayLine(connection, auth, orderNo, location, item) {
  if (!/^\d+$/.test(item.lineNo)) {
    throw err.validation('上架行号格式不正确');
  }
  const lineNo = Number(item.lineNo);
  if (!Number.isSafeInteger(lineNo) || lineNo <= 0) {
    throw err.validation('上架行号格式不正确');
  }

  const order = await queryOne(
    connection,
    'SELECT * FROM putaway_orders WHERE order_no = ? FOR UPDATE',
    [orderNo]
  );
  if (!order) throw err.notFound('未找到上架单');
  if (order.warehouse_code !== auth.warehouseCode) {
    throw err.forbidden('上架单不属于当前授权仓库');
  }
  if (order.status === '异常') {
    throw err.conflict('ORDER_CLOSED', '异常单据不能上架');
  }

  const line = await queryOne(
    connection,
    `SELECT pl.*, i.inventory_status, i.tool_condition, i.deleted_at,
            i.material_code, i.batch_no, i.next_inspection_date, m.requires_inspection
       FROM putaway_lines pl
       JOIN inventory i ON i.rfid = pl.rfid
       JOIN materials m ON m.code = i.material_code
      WHERE pl.order_no = ? AND pl.line_no = ? FOR UPDATE`,
    [orderNo, lineNo]
  );
  if (!line) throw err.validation('上架行号不存在，请刷新明细');
  if (line.rfid !== item.rfid) {
    throw err.conflict('STATE_CONFLICT', '标签与上架明细不匹配，请核对工具');
  }

  if (line.actual_location) {
    if (line.actual_location === location) return;
    throw err.conflict('STATE_CONFLICT', '本件已上架至其他货位，请刷新明细');
  }

  if (order.origin_kind === 'INBOUND') {
    const source = await queryOne(
      connection,
      'SELECT material_code, batch_no FROM inbound_lines WHERE order_no = ? AND line_no = ?',
      [order.inbound_order_no, line.inbound_line_no]
    );
    if (!source || source.material_code !== line.material_code || source.batch_no !== line.batch_no) {
      throw err.conflict('STATE_CONFLICT', '来源入库行与当前工具不一致');
    }
  } else if (order.origin_kind === 'WORKORDER_RETURN') {
    if (line.return_order_no !== order.return_order_no || !line.return_line_no) {
      throw err.conflict('STATE_CONFLICT', '本件不属于当前关联归还单');
    }
    const source = await queryOne(
      connection,
      'SELECT loan_id FROM return_lines WHERE order_no = ? AND line_no = ? AND rfid = ?',
      [line.return_order_no, line.return_line_no, item.rfid]
    );
    if (!source) throw err.conflict('STATE_CONFLICT', '来源归还行不存在');
  }

  if (line.deleted_at || line.tool_condition !== '好件') {
    throw err.conflict('TOOL_BLOCKED', '当前工具不允许普通上架');
  }
  if (order.origin_kind === 'WORKORDER_RETURN' && line.requires_inspection && line.next_inspection_date) {
    throw err.conflict('TOOL_BLOCKED', '已安排送检，不能通过普通归还上架');
  }
  if (line.inventory_status !== '待上架') {
    throw err.conflict('STATE_CONFLICT', '库存状态不允许上架，请刷新后重试');
  }

  const [updated] = await connection.query(
    `UPDATE putaway_lines
        SET actual_location = ?, putaway_at = UTC_TIMESTAMP(3), putaway_by = ?
      WHERE order_no = ? AND line_no = ? AND rfid = ? AND actual_location IS NULL`,
    [location, auth.userId, orderNo, lineNo, item.rfid]
  );
  if (updated.affectedRows !== 1) {
    throw err.conflict('STATE_CONFLICT', '本件状态已变化，请刷新后重试');
  }
  await connection.query(
    `UPDATE inventory
        SET inventory_status = '在库', location_code = ?, updated_at = UTC_TIMESTAMP(3)
      WHERE rfid = ?`,
    [location, item.rfid]
  );

  const [[summary]] = await connection.query(
    `SELECT COUNT(*) AS total, SUM(actual_location IS NOT NULL) AS done
       FROM putaway_lines WHERE order_no = ?`,
    [orderNo]
  );
  const done = Number(summary.done || 0);
  const total = Number(summary.total || 0);
  const status = done === total ? '已上架' : done === 0 ? '待上架' : '部分上架';
  await connection.query('UPDATE putaway_orders SET status = ? WHERE order_no = ?', [status, orderNo]);

  await logAction(connection, auth, 'putaway', 'CONFIRM', {
    orderNo,
    lineNo,
    rfid: item.rfid,
    before: { inventoryStatus: line.inventory_status, location: line.recommended_location },
    after: { inventoryStatus: '在库', location }
  });
}

router.post(
  '/toolLib/putaway/confirm',
  authenticate,
  requirePermission('putaway.write'),
  async (req, res) => {
    const { orderNo, location, items } = parsePutawayConfirmBody(req.body || {});
    const [orders] = await pool.query('SELECT order_no FROM putaway_orders WHERE order_no = ?', [orderNo]);
    let results;

    if (orders.length) {
      await preparePutawayConfirm(req.auth, orderNo, location);
      results = [];
      for (const item of items) {
        try {
          await withTransaction((connection) =>
            confirmPutawayLine(connection, req.auth, orderNo, location, item)
          );
          results.push({ lineNo: item.lineNo, success: true });
        } catch (error) {
          if (!(error instanceof AppError)) console.error('[putaway/confirm]', error);
          results.push({
            lineNo: item.lineNo,
            success: false,
            message: error instanceof AppError ? error.message : '上架失败，请稍后重试'
          });
        }
      }
    } else {
      const mockResult = vendorMock.putawayConfirm(orderNo, location, items, req.auth.userName);
      if (!mockResult) throw err.notFound('未找到上架单');
      results = mockResult.results;
    }

    const successCount = results.filter((result) => result.success).length;
    const message = `已处理 ${items.length} 件，成功 ${successCount} 件，失败 ${results.length - successCount} 件`;
    return sendSuccess(res, { orderNo, results }, message);
  }
);

module.exports = router;

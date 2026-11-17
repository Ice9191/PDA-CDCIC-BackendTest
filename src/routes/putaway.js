const express = require('express');
const { pool, withTransaction } = require('../db');
const { err, AppError } = require('../errors');
const { authenticate, requirePermission } = require('../auth');
const { putawayOrder } = require('../dto');
const { parsePagination, requiredString, normalizeRfid } = require('../utils');
const { paginate, page, findLocation, logAction, queryOne } = require('../services/shared');

const router = express.Router();

const ORDER_SQL = `
  SELECT po.order_no, po.inbound_order_no, po.origin_kind, po.status, po.warehouse_code,
         (SELECT u.name
            FROM putaway_lines done
            JOIN users u ON u.id = done.putaway_by
           WHERE done.order_no = po.order_no AND done.putaway_at IS NOT NULL
           ORDER BY done.putaway_at DESC, done.line_no DESC
           LIMIT 1) AS operator_name,
         (SELECT MAX(done.putaway_at) FROM putaway_lines done WHERE done.order_no = po.order_no) AS last_putaway_at
    FROM putaway_orders po
   WHERE po.warehouse_code = ? AND po.origin_kind = 'INBOUND'`;

const LINE_SQL = `
  SELECT pl.*, i.inventory_status, i.batch_no, m.code AS item_code,
         m.description AS material_description, m.unit
    FROM putaway_lines pl
    JOIN inventory i ON i.rfid = pl.rfid
    JOIN materials m ON m.code = i.material_code
   WHERE pl.order_no = ?
   ORDER BY pl.line_no`;

async function detail(orderNo, warehouseCode, connection = pool) {
  const order = await queryOne(
    connection,
    `${ORDER_SQL} AND po.order_no = ? ORDER BY po.created_at DESC, po.order_no`,
    [warehouseCode, orderNo]
  );
  if (!order) throw err.notFound('未找到上架单');
  const [lines] = await connection.query(LINE_SQL, [orderNo]);
  return putawayOrder(order, lines);
}

router.get('/', requirePermission('putaway.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const result = await paginate(
    pool,
    `${ORDER_SQL} ORDER BY po.created_at DESC, po.order_no`,
    [req.auth.warehouseCode],
    paging
  );
  const items = [];
  for (const row of result.rows) {
    const [lines] = await pool.query(LINE_SQL, [row.order_no]);
    items.push(putawayOrder(row, lines));
  }
  res.json(page(items, paging, result.total));
});

router.get('/:orderNo', requirePermission('putaway.read'), async (req, res) => {
  res.json({ data: await detail(req.params.orderNo, req.auth.warehouseCode) });
});

router.post('/confirm', requirePermission('putaway.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const lineNo = requiredString(body.lineNo, 'lineNo', 64);
  const rfid = normalizeRfid(body.rfid);
  const location = requiredString(body.location, 'location', 64);
  const data = await withTransaction(async (connection) => {
    const order = await queryOne(
      connection,
      `SELECT * FROM putaway_orders
        WHERE order_no = ? AND warehouse_code = ? AND origin_kind = 'INBOUND' FOR UPDATE`,
      [orderNo, req.auth.warehouseCode]
    );
    if (!order) throw err.notFound('未找到上架单');
    if (order.status === '异常') {
      throw err.conflict('ORDER_CLOSED', '异常单据不能启动上架，请核对入库来源单据');
    }

    const line = await queryOne(
      connection,
      `SELECT pl.*, i.inventory_status, i.tool_condition, i.deleted_at,
              i.material_code, i.batch_no, m.requires_inspection
         FROM putaway_lines pl
         JOIN inventory i ON i.rfid = pl.rfid
         JOIN materials m ON m.code = i.material_code
        WHERE pl.order_no = ? AND CAST(pl.line_no AS CHAR) = ? AND pl.rfid = ? FOR UPDATE`,
      [orderNo, lineNo, rfid]
    );
    if (!line) {
      const match = await queryOne(connection, 'SELECT line_no FROM putaway_lines WHERE order_no = ? AND rfid = ?', [orderNo, rfid]);
      if (match) throw err.conflict('STATE_CONFLICT', '行号与 RFID 不匹配');
      throw new AppError(404, 'RFID_NOT_IN_ORDER', 'RFID 不属于当前上架单，请核对工具');
    }

    if (line.actual_location) {
      if (line.actual_location === location) return detail(orderNo, req.auth.warehouseCode, connection);
      throw err.conflict('STATE_CONFLICT', '本件已上架到其他货位');
    }

    if (line.inbound_line_no === null || !order.inbound_order_no) {
      throw err.conflict('STATE_CONFLICT', '来源入库行缺失，不能上架');
    }
    const [sourceRows] = await connection.query(
      'SELECT material_code, batch_no FROM inbound_lines WHERE order_no = ? AND line_no = ?',
      [order.inbound_order_no, line.inbound_line_no]
    );
    const source = sourceRows[0];
    if (!source || source.material_code !== line.material_code || source.batch_no !== line.batch_no) {
      throw err.conflict('STATE_CONFLICT', '来源入库行与当前工具不一致');
    }

    if (line.deleted_at || line.tool_condition !== '好件') {
      throw err.conflict('TOOL_BLOCKED', '当前工具不允许普通上架');
    }
    if (line.inventory_status !== '待上架') {
      throw err.conflict('STATE_CONFLICT', '库存状态不允许上架，请刷新后重试');
    }

    await findLocation(connection, location, req.auth.warehouseCode);
    await connection.query(
      `UPDATE putaway_lines
          SET actual_location = ?, putaway_at = UTC_TIMESTAMP(3), putaway_by = ?
        WHERE order_no = ? AND line_no = ? AND rfid = ?`,
      [location, req.auth.userId, orderNo, line.line_no, rfid]
    );
    await connection.query(
      `UPDATE inventory
          SET inventory_status = '在库', location_code = ?, updated_at = UTC_TIMESTAMP(3)
        WHERE rfid = ?`,
      [location, rfid]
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

    await logAction(connection, req.auth, 'putaway', 'CONFIRM', {
      orderNo,
      lineNo: line.line_no,
      rfid,
      before: { inventoryStatus: line.inventory_status, location: line.recommended_location },
      after: { inventoryStatus: '在库', location }
    });

    return detail(orderNo, req.auth.warehouseCode, connection);
  });

  res.json({ data });
});

module.exports = router;

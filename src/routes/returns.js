const express = require('express');
const { pool, withTransaction } = require('../db');
const { err, AppError } = require('../errors');
const { authenticate, requirePermission, orgFilter } = require('../auth');
const { returnOrderDetail } = require('../dto');
const { parsePagination, requiredInt, requiredString, normalizeRfid } = require('../utils');
const { paginate, page, findLocation, logAction, queryOne } = require('../services/shared');

const router = express.Router();

const ORDER_SQL = `
  SELECT po.order_no, po.return_order_no, po.status, po.created_at, po.warehouse_code,
         rt.returned_at, rt.returner_id, bo.work_order_no,
         wo.organization_code, wo.workshop, wo.team,
         COALESCE(returner.name, '') AS returner_name,
         creator.name AS created_by_name,
         (SELECT COUNT(*) FROM putaway_lines pl WHERE pl.order_no = po.order_no) AS total_count,
         (SELECT COUNT(*) FROM putaway_lines pl WHERE pl.order_no = po.order_no AND pl.actual_location IS NOT NULL) AS completed_count
    FROM putaway_orders po
    JOIN return_orders rt ON rt.order_no = po.return_order_no
    JOIN borrow_orders bo ON bo.order_no = rt.borrow_order_no
    JOIN work_orders wo ON wo.order_no = bo.work_order_no
    LEFT JOIN users returner ON returner.id = rt.returner_id
    JOIN users creator ON creator.id = po.created_by
   WHERE po.warehouse_code = ? AND po.origin_kind = 'WORKORDER_RETURN'`;

const TOOL_SQL = `
  SELECT pl.*, i.inventory_status, i.tool_condition, i.next_inspection_date,
         m.requires_inspection, m.code AS item_code,
         m.description AS material_description, m.unit
    FROM putaway_lines pl
    JOIN inventory i ON i.rfid = pl.rfid
    JOIN materials m ON m.code = i.material_code
   WHERE pl.order_no = ?
   ORDER BY pl.line_no`;

async function detail(orderNo, auth, connection = pool) {
  const scope = await orgFilter(connection, auth, 'wo');
  const order = await queryOne(
    connection,
    `${ORDER_SQL} AND po.order_no = ? ${scope.sql} ORDER BY po.created_at DESC, po.order_no`,
    [auth.warehouseCode, orderNo, ...scope.params]
  );
  if (!order) throw err.notFound('未找到归还上架单');
  const [tools] = await connection.query(TOOL_SQL, [orderNo]);
  return returnOrderDetail(order, tools);
}

router.get('/', requirePermission('returns.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const scope = await orgFilter(pool, req.auth, 'wo');
  const baseSql = `${ORDER_SQL} ${scope.sql} ORDER BY po.created_at DESC, po.order_no`;
  const result = await paginate(pool, baseSql, [req.auth.warehouseCode, ...scope.params], paging);
  const items = [];
  for (const row of result.rows) {
    const [tools] = await pool.query(TOOL_SQL, [row.order_no]);
    items.push(returnOrderDetail(row, tools));
  }
  res.json(page(items, paging, result.total));
});

router.get('/:orderNo', requirePermission('returns.read'), async (req, res) => {
  res.json({ data: await detail(req.params.orderNo, req.auth) });
});

router.post('/confirm', requirePermission('returns.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const lineNo = requiredInt(body.lineNo, 'lineNo');
  const rfid = normalizeRfid(body.rfid);
  const locationCode = requiredString(body.locationCode, 'locationCode', 64);

  const data = await withTransaction(async (connection) => {
    const scope = await orgFilter(connection, req.auth, 'wo');
    const order = await queryOne(
      connection,
      `${ORDER_SQL} AND po.order_no = ? ${scope.sql} ORDER BY po.created_at DESC, po.order_no FOR UPDATE`,
      [req.auth.warehouseCode, orderNo, ...scope.params]
    );
    if (!order) throw err.notFound('未找到归还上架单');

    const line = await queryOne(
      connection,
      `SELECT pl.*, i.inventory_status, i.tool_condition, i.deleted_at,
              i.next_inspection_date, m.requires_inspection
         FROM putaway_lines pl
         JOIN inventory i ON i.rfid = pl.rfid
         JOIN materials m ON m.code = i.material_code
        WHERE pl.order_no = ? AND pl.line_no = ? AND pl.rfid = ? FOR UPDATE`,
      [orderNo, lineNo, rfid]
    );
    if (!line) {
      const match = await queryOne(connection, 'SELECT line_no FROM putaway_lines WHERE order_no = ? AND rfid = ?', [orderNo, rfid]);
      if (match) throw err.conflict('STATE_CONFLICT', '行号与 RFID 不匹配');
      throw new AppError(404, 'RFID_NOT_IN_ORDER', 'RFID 不属于当前归还上架单');
    }
    if (line.return_order_no !== order.return_order_no || !line.return_line_no) {
      throw err.conflict('STATE_CONFLICT', '本件不属于当前关联归还单');
    }
    const returnLine = await queryOne(
      connection,
      'SELECT loan_id FROM return_lines WHERE order_no = ? AND line_no = ? AND rfid = ?',
      [line.return_order_no, line.return_line_no, rfid]
    );
    if (!returnLine) throw err.conflict('STATE_CONFLICT', '来源归还行不存在');

    if (line.actual_location) {
      if (line.actual_location === locationCode) return detail(orderNo, req.auth, connection);
      throw err.conflict('STATE_CONFLICT', '本件已上架到其他货位');
    }
    if (line.deleted_at || line.tool_condition !== '好件') {
      throw err.conflict('TOOL_BLOCKED', '坏件不能通过普通归还上架恢复可借用状态');
    }
    if (line.requires_inspection && line.next_inspection_date) {
      throw err.conflict('TOOL_BLOCKED', '已安排送检，不能通过普通归还上架');
    }
    if (line.inventory_status !== '待上架') {
      throw err.conflict('STATE_CONFLICT', '库存状态不允许普通归还上架');
    }

    const location = await findLocation(connection, locationCode, req.auth.warehouseCode);
    await connection.query(
      `UPDATE putaway_lines
          SET actual_location = ?, putaway_at = UTC_TIMESTAMP(3), putaway_by = ?
        WHERE order_no = ? AND line_no = ? AND rfid = ?`,
      [location, req.auth.userId, orderNo, lineNo, rfid]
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

    await logAction(connection, req.auth, 'returns', 'CONFIRM', {
      orderNo,
      lineNo,
      rfid,
      before: { inventoryStatus: line.inventory_status, location: line.recommended_location },
      after: { inventoryStatus: '在库', location }
    });

    return detail(orderNo, req.auth, connection);
  });

  res.json({ data });
});

module.exports = router;

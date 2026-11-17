const express = require('express');
const { pool, withTransaction } = require('../db');
const { err, AppError } = require('../errors');
const { authenticate, requirePermission, orgFilter } = require('../auth');
const { pickingOrderDetail, pickingStatus } = require('../dto');
const { parsePagination, requiredInt, requiredString, normalizeRfid, requiredStringArray } = require('../utils');
const { paginate, page, logAction, queryOne } = require('../services/shared');

const router = express.Router();

const ORDER_SQL = `
  SELECT po.order_no, po.borrow_order_no, po.status, po.created_at, po.closed_at,
         b.work_order_no, wo.organization_code, wo.workshop, wo.team, wo.planned_at,
         borrower.name AS borrower_name, creator.name AS created_by_name,
         (SELECT COUNT(*) FROM picking_lines pl WHERE pl.order_no = po.order_no) AS total_count,
         (SELECT COUNT(*) FROM picking_lines pl WHERE pl.order_no = po.order_no AND pl.picked_at IS NOT NULL) AS picked_count
    FROM picking_orders po
    JOIN borrow_orders b ON b.order_no = po.borrow_order_no
    JOIN work_orders wo ON wo.order_no = b.work_order_no
    JOIN users borrower ON borrower.id = b.borrower_id
    JOIN users creator ON creator.id = po.created_by
   WHERE po.warehouse_code = ?`;

const TOOL_SQL = `
  SELECT pl.line_no, pl.rfid, pl.recommended_location, pl.picked_at,
         i.warehouse_code, i.inventory_status, i.tool_condition,
         m.code AS item_code, m.description AS material_description, m.unit,
         (pl.picked_at IS NOT NULL OR EXISTS (
            SELECT 1 FROM inventory_reservations r
             WHERE r.rfid = pl.rfid AND r.owner_kind = 'PICKING' AND r.owner_order_no = pl.order_no
         )) AS reservation_ok
    FROM picking_lines pl
    JOIN inventory i ON i.rfid = pl.rfid
    JOIN materials m ON m.code = i.material_code
   WHERE pl.order_no = ?
   ORDER BY pl.line_no`;

async function orderWithScope(connection, orderNo, auth) {
  const scope = await orgFilter(connection, auth, 'wo');
  return queryOne(
    connection,
    `${ORDER_SQL} AND po.order_no = ? ${scope.sql} ORDER BY po.created_at DESC, po.order_no FOR UPDATE`,
    [auth.warehouseCode, orderNo, ...scope.params]
  );
}

async function detail(orderNo, auth, connection = pool) {
  const scope = await orgFilter(connection, auth, 'wo');
  const order = await queryOne(
    connection,
    `${ORDER_SQL} AND po.order_no = ? ${scope.sql} ORDER BY po.created_at DESC, po.order_no`,
    [auth.warehouseCode, orderNo, ...scope.params]
  );
  if (!order) throw err.notFound('未找到拣选单');
  const [tools] = await connection.query(TOOL_SQL, [orderNo]);
  return pickingOrderDetail(order, tools);
}

router.get('/', requirePermission('picking.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const scope = await orgFilter(pool, req.auth, 'wo');
  const baseSql = `${ORDER_SQL} ${scope.sql} ORDER BY po.created_at DESC, po.order_no`;
  const result = await paginate(pool, baseSql, [req.auth.warehouseCode, ...scope.params], paging);
  const items = [];
  for (const row of result.rows) {
    const [tools] = await pool.query(TOOL_SQL, [row.order_no]);
    items.push(pickingOrderDetail(row, tools));
  }
  res.json(page(items, paging, result.total));
});

router.get('/:orderNo', requirePermission('picking.read'), async (req, res) => {
  res.json({ data: await detail(req.params.orderNo, req.auth) });
});

router.post('/confirm', requirePermission('picking.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const rfids = requiredStringArray(body.rfids, 'rfids', normalizeRfid);

  const data = await withTransaction(async (connection) => {
    const order = await orderWithScope(connection, orderNo, req.auth);
    if (!order) throw err.notFound('未找到拣选单');
    const status = pickingStatus(order);
    if (status === 'CLOSED') throw err.conflict('ORDER_CLOSED', '拣选单已关闭，不能继续拣选');

    for (const rfid of rfids) {
      const line = await queryOne(
        connection,
        `SELECT pl.*, i.inventory_status, i.tool_condition, i.deleted_at
           FROM picking_lines pl
           JOIN inventory i ON i.rfid = pl.rfid
          WHERE pl.order_no = ? AND pl.rfid = ? FOR UPDATE`,
        [orderNo, rfid]
      );
      if (!line) throw new AppError(404, 'RFID_NOT_IN_ORDER', `RFID ${rfid} 不属于当前拣选单`);
      if (line.picked_at) continue;
      if (line.warehouse_code !== req.auth.warehouseCode) {
        throw err.forbidden('工具不属于当前授权仓库');
      }
      if (line.deleted_at || line.tool_condition !== '好件') {
        throw err.conflict('TOOL_BLOCKED', `RFID ${rfid} 质量状态不允许拣选`);
      }
      if (line.inventory_status !== '待拣选') {
        throw err.conflict('STATE_CONFLICT', `RFID ${rfid} 库存状态不允许拣选`);
      }
      const [reservations] = await connection.query(
        `SELECT owner_kind, owner_order_no FROM inventory_reservations WHERE rfid = ?`,
        [rfid]
      );
      const reservation = reservations[0];
      if (reservation && !(reservation.owner_kind === 'PICKING' && reservation.owner_order_no === orderNo)) {
        throw err.conflict('RFID_RESERVED', `RFID ${rfid} 已被其他单据占用`);
      }

      await connection.query(
        `UPDATE picking_lines SET picked_at = UTC_TIMESTAMP(3), picked_by = ?
          WHERE order_no = ? AND line_no = ? AND rfid = ?`,
        [req.auth.userId, orderNo, line.line_no, rfid]
      );
      await connection.query(
        `UPDATE inventory
            SET inventory_status = '已备货', updated_at = UTC_TIMESTAMP(3)
          WHERE rfid = ?`,
        [rfid]
      );
      await connection.query(
        `DELETE FROM inventory_reservations
          WHERE rfid = ? AND owner_kind = 'PICKING' AND owner_order_no = ?`,
        [rfid, orderNo]
      );
      await logAction(connection, req.auth, 'picking', 'CONFIRM', {
        orderNo,
        lineNo: line.line_no,
        rfid,
        before: { inventoryStatus: line.inventory_status, completed: false },
        after: { inventoryStatus: '已备货', completed: true }
      });
    }

    const [[summary]] = await connection.query(
      `SELECT COUNT(*) AS total, SUM(picked_at IS NOT NULL) AS picked
         FROM picking_lines WHERE order_no = ?`,
      [orderNo]
    );
    const picked = Number(summary.picked || 0);
    const total = Number(summary.total || 0);
    const nextStatus = picked === total ? 'PICKED' : picked === 0 ? 'UNPICKED' : 'PARTIALLY_PICKED';
    await connection.query('UPDATE picking_orders SET status = ? WHERE order_no = ?', [nextStatus, orderNo]);

    return detail(orderNo, req.auth, connection);
  });

  res.json({ data });
});

router.post('/:orderNo/close', requirePermission('picking.write'), async (req, res) => {
  const orderNo = requiredString(req.params.orderNo, 'orderNo', 64);
  const data = await withTransaction(async (connection) => {
    const order = await orderWithScope(connection, orderNo, req.auth);
    if (!order) throw err.notFound('未找到拣选单');
    const status = pickingStatus(order);
    if (status === 'CLOSED') return detail(orderNo, req.auth, connection);
    if (status === 'PICKED') {
      throw err.conflict('STATE_CONFLICT', '已全部拣选的单据不能关闭');
    }

    await connection.query(
      'UPDATE picking_orders SET status = ?, closed_at = UTC_TIMESTAMP(3) WHERE order_no = ?',
      ['CLOSED', orderNo]
    );
    await connection.query(
      `DELETE r FROM inventory_reservations r
         JOIN picking_lines pl ON pl.rfid = r.rfid
        WHERE pl.order_no = ? AND pl.picked_at IS NULL
          AND r.owner_kind = 'PICKING' AND r.owner_order_no = ?`,
      [orderNo, orderNo]
    );
    await logAction(connection, req.auth, 'picking', 'CLOSE', {
      orderNo,
      before: { status },
      after: { status: 'CLOSED', pendingCount: order.total_count - order.picked_count }
    });
    return detail(orderNo, req.auth, connection);
  });
  res.json({ data });
});

module.exports = router;

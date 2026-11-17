const express = require('express');
const { pool, withTransaction } = require('../db');
const { err } = require('../errors');
const { authenticate, requirePermission } = require('../auth');
const { stockDetail, overdueAlert } = require('../dto');
const { parsePagination, normalizeRfid, requiredString } = require('../utils');
const { paginate, page, logAction, queryOne } = require('../services/shared');

const router = express.Router();

const INVENTORY_SQL = `
  SELECT i.*, i.material_code AS item_code,
         m.description, m.specification, m.unit, m.category,
         m.requires_inspection, m.inspection_cycle_months
    FROM inventory i
    JOIN materials m ON m.code = i.material_code
   WHERE i.warehouse_code = ? AND i.deleted_at IS NULL
   ORDER BY i.updated_at DESC, i.rfid`;

const ALERT_SQL = `
  SELECT a.alert_id, a.alert_type, a.status, a.handling_status,
         l.work_order_no, l.borrow_order_no, l.borrowed_at, l.due_at, l.rfid,
         borrower.name AS borrower_name,
         m.description AS material_description, m.code AS item_code
    FROM overdue_alerts a
    JOIN loan_records l ON l.id = a.loan_id
    JOIN users borrower ON borrower.id = l.borrower_id
    JOIN inventory i ON i.rfid = l.rfid
    JOIN materials m ON m.code = i.material_code
   WHERE i.warehouse_code = ? AND a.closed_at IS NULL
   ORDER BY a.created_at DESC, a.alert_id`;

async function detail(rfid, warehouseCode, connection = pool) {
  const row = await queryOne(
    connection,
    `${INVENTORY_SQL.replace('ORDER BY i.updated_at DESC, i.rfid', 'AND i.rfid = ? ORDER BY i.updated_at DESC, i.rfid')}`,
    [warehouseCode, rfid]
  );
  if (!row) throw err.notFound('未找到库存明细');
  return stockDetail(row);
}

router.get('/', requirePermission('inventory.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const result = await paginate(pool, INVENTORY_SQL, [req.auth.warehouseCode], paging);
  res.json(page(result.rows.map(stockDetail), paging, result.total));
});

router.patch('/:rfid/condition', requirePermission('inventory.write'), async (req, res) => {
  const rfid = normalizeRfid(req.params.rfid);
  const condition = requiredString((req.body || {}).condition, 'condition', 10);
  if (!['好件', '坏件'].includes(condition)) {
    throw err.validation('condition 只能是好件或坏件');
  }

  const data = await withTransaction(async (connection) => {
    const row = await queryOne(
      connection,
      `SELECT i.*, i.material_code AS item_code,
              m.description, m.specification, m.unit, m.category,
              m.requires_inspection, m.inspection_cycle_months
         FROM inventory i
         JOIN materials m ON m.code = i.material_code
        WHERE i.rfid = ? AND i.warehouse_code = ? AND i.deleted_at IS NULL FOR UPDATE`,
      [rfid, req.auth.warehouseCode]
    );
    if (!row) throw err.notFound('未找到库存明细');
    if (row.tool_condition === condition) return stockDetail(row);

    await connection.query(
      'UPDATE inventory SET tool_condition = ?, updated_at = UTC_TIMESTAMP(3) WHERE rfid = ?',
      [condition, rfid]
    );
    await logAction(connection, req.auth, 'inventory', 'CHANGE_CONDITION', {
      rfid,
      before: { condition: row.tool_condition, inventoryStatus: row.inventory_status },
      after: { condition, inventoryStatus: row.inventory_status }
    });
    return detail(rfid, req.auth.warehouseCode, connection);
  });

  res.json({ data });
});

const overdueRouter = express.Router();

overdueRouter.get('/', requirePermission('overdueAlerts.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const result = await paginate(pool, ALERT_SQL, [req.auth.warehouseCode], paging);
  res.json(page(result.rows.map(overdueAlert), paging, result.total));
});

module.exports = { router, overdueRouter };

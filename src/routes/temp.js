const express = require('express');
const { pool, withTransaction } = require('../db');
const { err } = require('../errors');
const { authenticate, requirePermission } = require('../auth');
const { tempBorrowOrderDetail, tempReturnOrderDetail } = require('../dto');
const {
  parsePagination,
  normalizeRfid,
  requiredString,
  requiredInt,
  optionalString,
  requiredStringArray,
  makeId,
  sha256Buffer,
  stableStringify,
  str
} = require('../utils');
const { paginate, page, findLocation, logAction, queryOne } = require('../services/shared');

const router = express.Router();

const TOOL_SQL = `
  SELECT i.rfid, i.material_code AS item_code, m.description AS material_description,
         m.unit, i.location_code
    FROM inventory i
    JOIN materials m ON m.code = i.material_code
   WHERE i.warehouse_code = ? AND i.inventory_status = '在库'
     AND i.tool_condition = '好件' AND i.deleted_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM inventory_reservations r WHERE r.rfid = i.rfid)
   ORDER BY i.updated_at DESC, i.rfid`;

const BORROW_ORDER_SQL = `
  SELECT bo.*, borrower.name AS borrower_name, creator.name AS created_by_name,
         (SELECT COUNT(*) FROM temp_borrow_lines bl WHERE bl.order_no = bo.order_no) AS total_count,
         (SELECT COUNT(*) FROM temp_borrow_lines bl WHERE bl.order_no = bo.order_no AND bl.borrowed_at IS NOT NULL) AS borrowed_count
    FROM temp_borrow_orders bo
    JOIN users borrower ON borrower.id = bo.borrower_id
    JOIN users creator ON creator.id = bo.created_by
   WHERE bo.warehouse_code = ?
   ORDER BY bo.created_at DESC, bo.order_no`;

const BORROW_LINE_SQL = `
  SELECT bl.line_no, bl.borrowed_at, i.rfid, i.material_code AS item_code,
         m.description AS material_description, m.unit, i.location_code,
         otl.completed_at AS picked_at
    FROM temp_borrow_lines bl
    JOIN inventory i ON i.rfid = bl.rfid
    JOIN materials m ON m.code = i.material_code
    LEFT JOIN other_tasks ot
           ON ot.task_kind = 'PICKING' AND ot.source_type = 'TEMPORARY' AND ot.source_no = bl.order_no
    LEFT JOIN other_task_lines otl ON otl.task_id = ot.id AND otl.rfid = bl.rfid
   WHERE bl.order_no = ?
   ORDER BY bl.line_no`;

const RETURN_ORDER_SQL = `
  SELECT tro.*,
         COALESCE(bo.work_order_no, tro.work_order_no, sample_loan.work_order_no, '') AS work_order_no,
         COALESCE(borrower.name, '') AS borrower_name,
         creator.name AS created_by_name,
         returner.name AS returner_name,
         returner.employee_no AS returner_employee_no,
         (SELECT COUNT(*) FROM temp_return_lines rl WHERE rl.order_no = tro.order_no) AS total_count,
         (SELECT COUNT(*) FROM temp_return_lines rl WHERE rl.order_no = tro.order_no AND rl.returned_at IS NOT NULL) AS returned_count
    FROM temp_return_orders tro
    LEFT JOIN temp_borrow_orders tbo ON tbo.order_no = tro.borrow_order_no AND tro.origin_kind = 'TEMPORARY'
    LEFT JOIN borrow_orders bo ON bo.order_no = tro.borrow_order_no AND tro.origin_kind = 'WORKORDER'
    LEFT JOIN loan_records sample_loan
           ON sample_loan.id = (SELECT l.id FROM loan_records l WHERE l.borrow_order_no = tro.borrow_order_no ORDER BY l.borrow_line_no LIMIT 1)
    LEFT JOIN users borrower ON borrower.id = COALESCE(tbo.borrower_id, sample_loan.borrower_id)
    JOIN users creator ON creator.id = tro.created_by
    LEFT JOIN users returner ON returner.id = tro.returner_id
   WHERE tro.warehouse_code = ?
   ORDER BY tro.created_at DESC, tro.order_no`;

const RETURN_LINE_SQL = `
  SELECT rl.line_no, rl.actual_location, rl.returned_at, l.rfid, l.borrow_order_no,
         l.borrowed_at, borrower.name AS borrower_name,
         i.material_code AS item_code, m.description AS material_description,
         m.unit, i.location_code
    FROM temp_return_lines rl
    JOIN loan_records l ON l.id = rl.loan_id
    JOIN inventory i ON i.rfid = l.rfid
    JOIN materials m ON m.code = i.material_code
    LEFT JOIN users borrower ON borrower.id = l.borrower_id
   WHERE rl.order_no = ?
   ORDER BY rl.line_no`;

async function borrowDetail(orderNo, warehouseCode, connection = pool) {
  const order = await queryOne(
    connection,
    `${BORROW_ORDER_SQL.replace('ORDER BY bo.created_at DESC, bo.order_no', 'AND bo.order_no = ? ORDER BY bo.created_at DESC, bo.order_no')}`,
    [warehouseCode, orderNo]
  );
  if (!order) throw err.notFound('未找到临时借出单');
  const [lines] = await connection.query(BORROW_LINE_SQL, [orderNo]);
  return tempBorrowOrderDetail(order, lines);
}

async function returnDetail(orderNo, warehouseCode, connection = pool) {
  const order = await queryOne(
    connection,
    `${RETURN_ORDER_SQL.replace('ORDER BY tro.created_at DESC, tro.order_no', 'AND tro.order_no = ? ORDER BY tro.created_at DESC, tro.order_no')}`,
    [warehouseCode, orderNo]
  );
  if (!order) throw err.notFound('未找到临时归还单');
  const [lines] = await connection.query(RETURN_LINE_SQL, [orderNo]);
  return tempReturnOrderDetail(order, lines);
}

async function resolveEmployee(connection, employeeNo, field) {
  const user = await queryOne(
    connection,
    'SELECT id, name FROM users WHERE employee_no = ? AND enabled = TRUE',
    [employeeNo]
  );
  if (!user) throw err.notFound(`${field} 未匹配到启用人员`);
  return user;
}

router.get('/available-tools', requirePermission('tempBorrow.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const result = await paginate(pool, TOOL_SQL, [req.auth.warehouseCode], paging);
  const items = result.rows.map((row) => ({
    rfid: str(row.rfid),
    itemCode: str(row.item_code),
    name: str(row.material_description),
    unit: str(row.unit),
    location: str(row.location_code)
  }));
  res.json(page(items, paging, result.total));
});

router.get('/borrow-orders', requirePermission('tempBorrow.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const result = await paginate(pool, BORROW_ORDER_SQL, [req.auth.warehouseCode], paging);
  const items = [];
  for (const row of result.rows) {
    const [lines] = await pool.query(BORROW_LINE_SQL, [row.order_no]);
    items.push(tempBorrowOrderDetail(row, lines));
  }
  res.json(page(items, paging, result.total));
});

router.post('/borrow-orders', requirePermission('tempBorrow.write'), async (req, res) => {
  const body = req.body || {};
  const requestId = requiredString(body.requestId, 'requestId', 36);
  const borrowerEmployeeNo = requiredString(body.borrowerEmployeeNo, 'borrowerEmployeeNo', 64);
  const workOrderNo = optionalString(body.workOrderNo, 'workOrderNo', 64).trim();
  const workshop = requiredString(body.workshop, 'workshop', 100);
  const team = requiredString(body.team, 'team', 100);
  const remark = optionalString(body.remark, 'remark', 1000);
  const rfids = requiredStringArray(body.rfids, 'rfids', normalizeRfid);

  const data = await withTransaction(async (connection) => {
    const borrower = await resolveEmployee(connection, borrowerEmployeeNo, '借用人工号');
    const requestHash = sha256Buffer(stableStringify({
      requestId,
      borrowerEmployeeNo,
      workOrderNo,
      workshop,
      team,
      remark,
      rfids: [...rfids].sort()
    }));

    const existing = await queryOne(
      connection,
      'SELECT * FROM temp_borrow_orders WHERE created_by = ? AND request_id = ? FOR UPDATE',
      [req.auth.userId, requestId]
    );
    if (existing) {
      if (!Buffer.from(existing.request_hash).equals(requestHash)) {
        throw err.conflict('REQUEST_ID_REUSED', '相同请求标识对应了不同的单据内容');
      }
      return borrowDetail(existing.order_no, req.auth.warehouseCode, connection);
    }

    const inventoryRows = [];
    for (const rfid of rfids) {
      const item = await queryOne(
        connection,
        `SELECT i.*, r.rfid AS reserved_rfid
           FROM inventory i
           LEFT JOIN inventory_reservations r ON r.rfid = i.rfid
          WHERE i.rfid = ? FOR UPDATE`,
        [rfid]
      );
      if (!item || item.deleted_at) throw err.notFound(`RFID ${rfid} 不存在或已逻辑删除`);
      if (item.warehouse_code !== req.auth.warehouseCode) {
        throw err.forbidden(`RFID ${rfid} 不属于当前授权仓库`);
      }
      if (item.reserved_rfid) throw err.conflict('RFID_RESERVED', `RFID ${rfid} 已被其他单据占用`);
      if (item.inventory_status !== '在库' || item.tool_condition !== '好件') {
        throw err.conflict('TOOL_BLOCKED', `RFID ${rfid} 当前不可借用`);
      }
      inventoryRows.push(item);
    }

    const orderNo = makeId('TB');
    await connection.query(
      `INSERT INTO temp_borrow_orders
         (order_no, request_id, request_hash, work_order_no, borrower_id, workshop, team,
          remark, warehouse_code, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
      [
        orderNo,
        requestId,
        requestHash,
        workOrderNo || null,
        borrower.id,
        workshop,
        team,
        remark,
        req.auth.warehouseCode,
        req.auth.userId
      ]
    );

    const taskId = `OTP-${orderNo}`;
    await connection.query(
      `INSERT INTO other_tasks
         (id, task_kind, source_type, source_no, warehouse_code, source_ready, source_date, created_at)
       VALUES (?, 'PICKING', 'TEMPORARY', ?, ?, TRUE, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
      [taskId, orderNo, req.auth.warehouseCode]
    );

    for (let index = 0; index < inventoryRows.length; index += 1) {
      const item = inventoryRows[index];
      const lineNo = index + 1;
      await connection.query(
        `INSERT INTO temp_borrow_lines (order_no, line_no, rfid, borrowed_at, borrowed_by)
         VALUES (?, ?, ?, NULL, NULL)`,
        [orderNo, lineNo, item.rfid]
      );
      await connection.query(
        `INSERT INTO other_task_lines
           (task_id, line_no, rfid, warehouse_code, original_location, actual_location, completed_at, completed_by)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)`,
        [taskId, lineNo, item.rfid, req.auth.warehouseCode, item.location_code]
      );
      await connection.query(
        `INSERT INTO inventory_reservations (rfid, owner_kind, owner_order_no, owner_line_no, reserved_at)
         VALUES (?, 'TEMPORARY', ?, ?, UTC_TIMESTAMP(3))`,
        [item.rfid, orderNo, lineNo]
      );
    }

    await logAction(connection, req.auth, 'tempBorrow', 'CREATE', {
      orderNo,
      before: null,
      after: { rfids, borrowerEmployeeNo }
    });

    return borrowDetail(orderNo, req.auth.warehouseCode, connection);
  });

  res.status(201).json({ data });
});

router.post('/borrow-orders/confirm', requirePermission('tempBorrow.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const lineNo = requiredInt(body.lineNo, 'lineNo');
  const rfid = normalizeRfid(body.rfid);

  const data = await withTransaction(async (connection) => {
    const order = await queryOne(
      connection,
      'SELECT * FROM temp_borrow_orders WHERE order_no = ? AND warehouse_code = ? FOR UPDATE',
      [orderNo, req.auth.warehouseCode]
    );
    if (!order) throw err.notFound('未找到临时借出单');

    const line = await queryOne(
      connection,
      `SELECT bl.*, i.inventory_status, i.tool_condition, i.deleted_at, i.location_code
         FROM temp_borrow_lines bl
         JOIN inventory i ON i.rfid = bl.rfid
        WHERE bl.order_no = ? AND bl.line_no = ? AND bl.rfid = ? FOR UPDATE`,
      [orderNo, lineNo, rfid]
    );
    if (!line) throw err.notFound('RFID 不属于当前临时借出单');
    if (line.borrowed_at) return borrowDetail(orderNo, req.auth.warehouseCode, connection);

    const [[pickSummary]] = await connection.query(
      `SELECT COUNT(*) AS total, SUM(otl.completed_at IS NOT NULL) AS picked
         FROM temp_borrow_lines bl
         LEFT JOIN other_tasks ot
                ON ot.task_kind = 'PICKING' AND ot.source_type = 'TEMPORARY' AND ot.source_no = bl.order_no
         LEFT JOIN other_task_lines otl ON otl.task_id = ot.id AND otl.rfid = bl.rfid
        WHERE bl.order_no = ?`,
      [orderNo]
    );
    if (Number(pickSummary.total || 0) === 0 || Number(pickSummary.picked || 0) < Number(pickSummary.total)) {
      throw err.conflict('STATE_CONFLICT', '请先完成本单全部器具的 PDA 拣选');
    }
    if (line.deleted_at || line.tool_condition !== '好件' || line.inventory_status !== '已备货') {
      throw err.conflict('TOOL_BLOCKED', '当前工具状态不允许确认借出');
    }

    const [reservations] = await connection.query(
      'SELECT owner_kind, owner_order_no FROM inventory_reservations WHERE rfid = ?',
      [rfid]
    );
    const reservation = reservations[0];
    if (reservation && !(reservation.owner_kind === 'TEMPORARY' && reservation.owner_order_no === orderNo)) {
      throw err.conflict('RFID_RESERVED', `RFID ${rfid} 已被其他单据占用`);
    }

    const loanId = makeId('LOAN');
    const dueAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await connection.query(
      `INSERT INTO loan_records
         (id, origin_kind, borrow_order_no, borrow_line_no, work_order_no, rfid,
          borrower_id, operator_id, borrowed_at, due_at, status, returned_at, returner_id)
       VALUES (?, 'TEMPORARY', ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?, 'BORROWED', NULL, NULL)`,
      [
        loanId,
        orderNo,
        lineNo,
        str(order.work_order_no) || null,
        rfid,
        order.borrower_id,
        req.auth.userId,
        dueAt
      ]
    );
    await connection.query(
      `INSERT INTO loan_events
         (id, loan_id, event_type, actor_id, occurred_at, warehouse_code, location_code)
       VALUES (?, ?, 'BORROW', ?, UTC_TIMESTAMP(3), ?, ?)`,
      [makeId('EVT'), loanId, req.auth.userId, req.auth.warehouseCode, line.location_code]
    );

    await connection.query(
      'UPDATE temp_borrow_lines SET borrowed_at = UTC_TIMESTAMP(3), borrowed_by = ? WHERE order_no = ? AND line_no = ?',
      [req.auth.userId, orderNo, lineNo]
    );
    await connection.query(
      `UPDATE inventory
          SET inventory_status = '已借出', updated_at = UTC_TIMESTAMP(3)
        WHERE rfid = ?`,
      [rfid]
    );
    await connection.query(
      `DELETE FROM inventory_reservations
        WHERE rfid = ? AND owner_kind = 'TEMPORARY' AND owner_order_no = ?`,
      [rfid, orderNo]
    );

    let returnOrder = await queryOne(
      connection,
      `SELECT * FROM temp_return_orders
        WHERE origin_kind = 'TEMPORARY' AND borrow_order_no = ? FOR UPDATE`,
      [orderNo]
    );
    if (!returnOrder) {
      const returnOrderNo = makeId('TR');
      await connection.query(
        `INSERT INTO temp_return_orders
           (order_no, origin_kind, borrow_order_no, work_order_no, returner_id, default_location,
            remark, warehouse_code, created_by, created_at)
         VALUES (?, 'TEMPORARY', ?, ?, NULL, NULL, ?, ?, ?, UTC_TIMESTAMP(3))`,
        [
          returnOrderNo,
          orderNo,
          str(order.work_order_no) || null,
          `由临时借出单 ${orderNo} 自动生成`,
          req.auth.warehouseCode,
          req.auth.userId
        ]
      );
      returnOrder = { order_no: returnOrderNo };
    }
    const existingReturnLine = await queryOne(
      connection,
      'SELECT line_no FROM temp_return_lines WHERE loan_id = ?',
      [loanId]
    );
    if (!existingReturnLine) {
      await connection.query(
        `INSERT INTO temp_return_lines
           (order_no, line_no, loan_id, warehouse_code, actual_location, returned_at, returned_by, returner_id)
         VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL)`,
        [returnOrder.order_no, lineNo, loanId, req.auth.warehouseCode]
      );
    }

    await logAction(connection, req.auth, 'tempBorrow', 'CONFIRM', {
      orderNo,
      lineNo,
      rfid,
      before: { inventoryStatus: line.inventory_status, borrowed: false },
      after: { inventoryStatus: '已借出', borrowed: true, loanId }
    });

    return borrowDetail(orderNo, req.auth.warehouseCode, connection);
  });

  res.json({ data });
});

router.get('/return-orders', requirePermission('tempReturn.read'), async (req, res) => {
  const paging = parsePagination(req.query);
  const result = await paginate(pool, RETURN_ORDER_SQL, [req.auth.warehouseCode], paging);
  const items = [];
  for (const row of result.rows) {
    const [lines] = await pool.query(RETURN_LINE_SQL, [row.order_no]);
    items.push(tempReturnOrderDetail(row, lines));
  }
  res.json(page(items, paging, result.total));
});

router.post('/return-orders/confirm', requirePermission('tempReturn.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const lineNo = requiredInt(body.lineNo, 'lineNo');
  const rfid = normalizeRfid(body.rfid);
  const borrowOrderNo = requiredString(body.borrowOrderNo, 'borrowOrderNo', 64);
  const returnerEmployeeNo = requiredString(body.returnerEmployeeNo, 'returnerEmployeeNo', 64);
  const locationInput = requiredString(body.location, 'location', 64);
  const workOrderNo = optionalString(body.workOrderNo, 'workOrderNo', 64).trim();
  const remark = optionalString(body.remark, 'remark', 1000);

  const data = await withTransaction(async (connection) => {
    const returner = await resolveEmployee(connection, returnerEmployeeNo, '归还人工号');
    const order = await queryOne(
      connection,
      'SELECT * FROM temp_return_orders WHERE order_no = ? AND warehouse_code = ? FOR UPDATE',
      [orderNo, req.auth.warehouseCode]
    );
    if (!order) throw err.notFound('未找到临时归还单');
    if (order.borrow_order_no !== borrowOrderNo) {
      throw err.conflict('STATE_CONFLICT', '关联借用单号与归还单不一致');
    }
    if (str(order.work_order_no) && workOrderNo && str(order.work_order_no) !== workOrderNo) {
      throw err.conflict('STATE_CONFLICT', '工单号与已有借出记录不一致，不能替换');
    }

    const line = await queryOne(
      connection,
      `SELECT rl.*, l.rfid AS loan_rfid, l.status AS loan_status, l.borrow_order_no,
              l.work_order_no AS loan_work_order_no, i.inventory_status, i.tool_condition,
              i.deleted_at, i.location_code
         FROM temp_return_lines rl
         JOIN loan_records l ON l.id = rl.loan_id
         JOIN inventory i ON i.rfid = l.rfid
        WHERE rl.order_no = ? AND rl.line_no = ? AND l.rfid = ? FOR UPDATE`,
      [orderNo, lineNo, rfid]
    );
    if (!line) throw err.notFound('RFID 不属于当前临时归还单');
    if (line.warehouse_code !== req.auth.warehouseCode) {
      throw err.forbidden('本件不属于当前授权仓库');
    }
    if (line.borrow_order_no !== borrowOrderNo) {
      throw err.conflict('STATE_CONFLICT', '本件关联的借用单与请求不一致');
    }
    if (line.loan_work_order_no && workOrderNo && line.loan_work_order_no !== workOrderNo) {
      throw err.conflict('STATE_CONFLICT', '工单号与已有借出记录不一致，不能替换');
    }
    if (line.returned_at) {
      if (line.actual_location === locationInput) return returnDetail(orderNo, req.auth.warehouseCode, connection);
      throw err.conflict('STATE_CONFLICT', '本件已按其他货位完成归还');
    }
    if (line.loan_status !== 'BORROWED') {
      throw err.conflict('STATE_CONFLICT', '本件借出记录不是待归还状态');
    }
    if (line.deleted_at) throw err.conflict('TOOL_BLOCKED', '当前工具已逻辑删除，不能归还');
    if (line.inventory_status !== '已借出') {
      throw err.conflict('STATE_CONFLICT', '库存状态不是已借出，不能归还');
    }

    const location = await findLocation(connection, locationInput, req.auth.warehouseCode);
    await connection.query(
      `UPDATE temp_return_lines
          SET actual_location = ?, returned_at = UTC_TIMESTAMP(3),
              returned_by = ?, returner_id = ?
        WHERE order_no = ? AND line_no = ?`,
      [location, req.auth.userId, returner.id, orderNo, lineNo]
    );
    await connection.query(
      `UPDATE temp_return_orders SET returner_id = ?, remark = ? WHERE order_no = ?`,
      [returner.id, remark, orderNo]
    );
    await connection.query(
      `UPDATE loan_records
          SET status = 'RETURNED', returned_at = UTC_TIMESTAMP(3), returner_id = ?
        WHERE id = ?`,
      [returner.id, rlLoanId(line)]
    );
    await connection.query(
      `INSERT INTO loan_events
         (id, loan_id, event_type, actor_id, occurred_at, warehouse_code, location_code)
       VALUES (?, ?, 'RETURN', ?, UTC_TIMESTAMP(3), ?, ?)`,
      [makeId('EVT'), rlLoanId(line), req.auth.userId, req.auth.warehouseCode, location]
    );
    await connection.query(
      `UPDATE inventory
          SET inventory_status = '在库', location_code = ?, updated_at = UTC_TIMESTAMP(3)
        WHERE rfid = ?`,
      [location, rfid]
    );
    await connection.query(
      `UPDATE overdue_alerts
          SET status = '已闭环', handling_status = '已处理', closed_at = UTC_TIMESTAMP(3)
        WHERE loan_id = ? AND closed_at IS NULL`,
      [rlLoanId(line)]
    );

    await logAction(connection, req.auth, 'tempReturn', 'CONFIRM', {
      orderNo,
      lineNo,
      rfid,
      before: { inventoryStatus: line.inventory_status, returned: false },
      after: { inventoryStatus: '在库', returned: true, location }
    });

    return returnDetail(orderNo, req.auth.warehouseCode, connection);
  });

  res.json({ data });
});

function rlLoanId(line) {
  return line.loan_id;
}

module.exports = router;

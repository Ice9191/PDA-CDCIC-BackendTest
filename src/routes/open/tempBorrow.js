const crypto = require('crypto');
const express = require('express');
const { pool, withTransaction } = require('../../db');
const { err } = require('../../errors');
const { sendSuccess } = require('../../response');
const { authenticate, requirePermission } = require('../../auth');
const {
  makeId,
  optionalString,
  requiredInt,
  requiredString,
  sha256Buffer,
  stableStringify,
  str
} = require('../../utils');
const { logAction, queryOne } = require('../../services/shared');
const { formatTime, openPageResult } = require('./common');

const router = express.Router();

const ORDER_STATUSES = ['PENDING', 'BORROWED'];

const TOOL_SQL = `
  SELECT i.rfid, i.material_code AS item_code, m.description AS material_description,
         m.unit, i.location_code
    FROM inventory i
    JOIN materials m ON m.code = i.material_code
   WHERE i.warehouse_code = ? AND i.inventory_status = '在库'
     AND i.tool_condition = '好件' AND i.deleted_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM inventory_reservations r WHERE r.rfid = i.rfid)
   ORDER BY i.updated_at DESC, i.rfid`;

const ORDER_SQL = `
  SELECT bo.*, borrower.name AS borrower_name, creator.name AS created_by_name,
         updater.name AS updated_by_name,
         (SELECT MAX(bl.borrowed_at) FROM temp_borrow_lines bl WHERE bl.order_no = bo.order_no) AS last_borrowed_at
    FROM temp_borrow_orders bo
    JOIN users borrower ON borrower.id = bo.borrower_id
    JOIN users creator ON creator.id = bo.created_by
    LEFT JOIN users updater
           ON updater.id = (SELECT bl.borrowed_by
                              FROM temp_borrow_lines bl
                             WHERE bl.order_no = bo.order_no AND bl.borrowed_at IS NOT NULL
                             ORDER BY bl.borrowed_at DESC, bl.line_no DESC
                             LIMIT 1)
   WHERE bo.warehouse_code = ?`;

const LINE_SQL = `
  SELECT bl.line_no, bl.borrowed_at,
         i.rfid, i.material_code AS item_code,
         COALESCE(m.description, '') AS description,
         COALESCE(m.unit, '') AS unit,
         COALESCE(creator.name, '') AS created_by_name,
         COALESCE(updater.name, '') AS updated_by_name,
         otl.completed_at AS picked_at,
         i.inventory_status, i.tool_condition, i.deleted_at, i.location_code
    FROM temp_borrow_lines bl
    JOIN temp_borrow_orders bo ON bo.order_no = bl.order_no
    JOIN inventory i ON i.rfid = bl.rfid
    JOIN materials m ON m.code = i.material_code
    LEFT JOIN users creator ON creator.id = bo.created_by
    LEFT JOIN users updater ON updater.id = bl.borrowed_by
    LEFT JOIN other_tasks ot
           ON ot.task_kind = 'PICKING' AND ot.source_type = 'TEMPORARY' AND ot.source_no = bl.order_no
    LEFT JOIN other_task_lines otl ON otl.task_id = ot.id AND otl.rfid = bl.rfid
   WHERE bl.order_no = ?
   ORDER BY bl.line_no`;

function mapOrder(order, lines) {
  const createdAt = formatTime(order.created_at);
  const borrowTime = formatTime(order.last_borrowed_at);
  const details = lines.map((row) => ({
    orderNo: String(order.order_no),
    lineNo: Number(row.line_no),
    status: row.borrowed_at ? 'BORROWED' : 'PENDING',
    rfid: String(row.rfid),
    itemCode: String(row.item_code),
    description: String(row.description),
    unit: String(row.unit),
    createdBy: String(row.created_by_name || ''),
    createdAt,
    updatedBy: String(row.updated_by_name || ''),
    updatedAt: formatTime(row.borrowed_at),
    picked: Boolean(row.picked_at)
  }));
  const status = details.length && details.every((item) => item.status === 'BORROWED')
    ? 'BORROWED'
    : 'PENDING';
  return {
    orderNo: String(order.order_no),
    status,
    workOrderNo: str(order.work_order_no),
    borrower: str(order.borrower_name),
    workshop: str(order.workshop),
    workGroup: str(order.team),
    borrowTime,
    remark: str(order.remark),
    createdBy: str(order.created_by_name),
    createdAt,
    updatedBy: str(order.updated_by_name || order.created_by_name),
    updatedAt: borrowTime || createdAt,
    details
  };
}

async function detail(connection, warehouseCode, orderNo) {
  const order = await queryOne(connection, `${ORDER_SQL} AND bo.order_no = ?`, [warehouseCode, orderNo]);
  if (!order) throw err.notFound('未找到临时借用单');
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

router.post('/temp-borrow/order/query', authenticate, requirePermission('tempBorrow.read'), async (req, res) => {
  const body = req.body || {};
  const keyword = optionalString(body.keyword, 'keyword', 128);
  const status = optionalString(body.status, 'status', 32);
  if (status && !ORDER_STATUSES.includes(status)) throw err.validation('status 取值不合法');

  const needle = keyword ? keyword.toLowerCase() : null;
  const rows = (await loadOrders(req.auth.warehouseCode))
    .filter((entry) => {
      if (status && entry.order.status !== status) return false;
      if (needle && ![entry.order.orderNo, entry.order.workOrderNo, entry.order.borrower]
        .some((value) => value.toLowerCase().includes(needle))) return false;
      return true;
    })
    .sort((a, b) => b.sortTime.localeCompare(a.sortTime) ||
      a.order.orderNo.localeCompare(b.order.orderNo))
    .map((entry) => entry.order);

  return openPageResult(res, rows, body);
});

router.post('/temp-borrow/order/detail/query', authenticate, requirePermission('tempBorrow.read'), async (req, res) => {
  const orderNo = requiredString((req.body || {}).orderNo, 'orderNo', 64);
  return sendSuccess(res, await detail(pool, req.auth.warehouseCode, orderNo), '成功');
});

router.get('/temp-borrow/order/options', authenticate, requirePermission('tempBorrow.read'), async (req, res) => {
  const warehouseCode = req.auth.warehouseCode;
  const [workshops] = await pool.query(
    `SELECT DISTINCT workshop FROM (
       SELECT workshop FROM temp_borrow_orders WHERE warehouse_code = ? AND workshop <> ''
       UNION SELECT workshop FROM work_orders WHERE workshop <> ''
     ) w ORDER BY workshop`,
    [warehouseCode]
  );
  const [workGroups] = await pool.query(
    `SELECT DISTINCT team FROM (
       SELECT team FROM temp_borrow_orders WHERE warehouse_code = ? AND team <> ''
       UNION SELECT team FROM work_orders WHERE team <> ''
     ) g ORDER BY team`,
    [warehouseCode]
  );
  const [users] = await pool.query('SELECT name FROM users WHERE enabled = TRUE ORDER BY name');
  const [tools] = await pool.query(TOOL_SQL, [warehouseCode]);

  return sendSuccess(res, {
    workshops: workshops.map((row) => str(row.workshop)),
    workGroups: workGroups.map((row) => str(row.team)),
    borrowers: users.map((row) => str(row.name)),
    inventory: tools.map((row) => ({
      rfid: str(row.rfid),
      itemCode: str(row.item_code),
      description: str(row.material_description),
      unit: str(row.unit),
      location: str(row.location_code)
    }))
  }, '成功');
});

router.post('/temp-borrow/order/create', authenticate, requirePermission('tempBorrow.write'), async (req, res) => {
  const body = req.body || {};
  const workOrderNo = optionalString(body.workOrderNo, 'workOrderNo', 64).trim();
  const borrower = requiredString(body.borrower, 'borrower', 100);
  const workshop = optionalString(body.workshop, 'workshop', 100).trim();
  const workGroup = optionalString(body.workGroup, 'workGroup', 100).trim();
  const remark = optionalString(body.remark, 'remark', 1000).trim();
  if (!Array.isArray(body.rfids) || body.rfids.length === 0) {
    throw err.validation('rfids 不能为空');
  }
  const rfids = body.rfids.map((value, index) => requiredString(value, `rfids[${index}]`, 128));
  if (new Set(rfids).size !== rfids.length) throw err.validation('rfids 不能重复');

  const data = await withTransaction(async (connection) => {
    const borrowerUser = await queryOne(
      connection,
      'SELECT id, name FROM users WHERE name = ? AND enabled = TRUE LIMIT 1',
      [borrower]
    );
    if (!borrowerUser) throw err.notFound('借用人未匹配到启用人员');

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
    const requestId = crypto.randomUUID();
    const requestHash = sha256Buffer(stableStringify({
      borrower,
      workOrderNo,
      workshop,
      workGroup,
      remark,
      rfids: [...rfids].sort()
    }));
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
        borrowerUser.id,
        workshop,
        workGroup,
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
      await connection.query(
        `UPDATE inventory SET inventory_status = '待拣选', updated_at = UTC_TIMESTAMP(3) WHERE rfid = ?`,
        [item.rfid]
      );
    }

    await logAction(connection, req.auth, 'tempBorrow', 'CREATE', {
      orderNo,
      before: null,
      after: { rfids, borrower }
    });

    return detail(connection, req.auth.warehouseCode, orderNo);
  });

  return sendSuccess(res, data, '成功');
});

router.post('/temp-borrow/confirm', authenticate, requirePermission('tempBorrow.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const lineNo = requiredInt(body.lineNo, 'lineNo');
  const rfid = requiredString(body.rfid, 'rfid', 128);

  const data = await withTransaction(async (connection) => {
    const order = await queryOne(
      connection,
      'SELECT * FROM temp_borrow_orders WHERE order_no = ? AND warehouse_code = ? FOR UPDATE',
      [orderNo, req.auth.warehouseCode]
    );
    if (!order) throw err.notFound('未找到临时借用单');

    const line = await queryOne(
      connection,
      `SELECT bl.*, i.inventory_status, i.tool_condition, i.deleted_at, i.location_code
         FROM temp_borrow_lines bl
         JOIN inventory i ON i.rfid = bl.rfid
        WHERE bl.order_no = ? AND bl.line_no = ? AND bl.rfid = ? FOR UPDATE`,
      [orderNo, lineNo, rfid]
    );
    if (!line) throw err.notFound('RFID 不属于当前临时借用单');
    if (line.borrowed_at) return detail(connection, req.auth.warehouseCode, orderNo);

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
      throw err.conflict('STATE_CONFLICT', '请先完成本单全部器具的拣选');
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
      `UPDATE inventory SET inventory_status = '已借出', updated_at = UTC_TIMESTAMP(3) WHERE rfid = ?`,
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

    return detail(connection, req.auth.warehouseCode, orderNo);
  });

  return sendSuccess(res, data, '成功');
});

module.exports = router;

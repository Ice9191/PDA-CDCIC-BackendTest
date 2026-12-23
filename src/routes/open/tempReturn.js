const express = require('express');
const { pool, withTransaction } = require('../../db');
const { err } = require('../../errors');
const { sendSuccess } = require('../../response');
const { authenticate, requirePermission } = require('../../auth');
const { makeId, optionalString, requiredInt, requiredString, str } = require('../../utils');
const { findLocation, logAction, queryOne } = require('../../services/shared');
const { formatTime, openPageResult } = require('./common');

const router = express.Router();

const ORDER_STATUSES = ['PENDING', 'RETURNED'];

const ORDER_SQL = `
  SELECT tro.*,
         COALESCE(bo.work_order_no, tro.work_order_no, sample_loan.work_order_no, '') AS work_order_no,
         COALESCE(tbo.workshop, '') AS workshop,
         COALESCE(tbo.team, '') AS work_group,
         COALESCE(borrower.name, '') AS borrower_name,
         COALESCE(creator.name, '') AS created_by_name,
         COALESCE(returner.name, '') AS returner_name,
         COALESCE(updater.name, '') AS updated_by_name,
         (SELECT MAX(rl.returned_at) FROM temp_return_lines rl WHERE rl.order_no = tro.order_no) AS last_returned_at
    FROM temp_return_orders tro
    LEFT JOIN temp_borrow_orders tbo ON tbo.order_no = tro.borrow_order_no AND tro.origin_kind = 'TEMPORARY'
    LEFT JOIN borrow_orders bo ON bo.order_no = tro.borrow_order_no AND tro.origin_kind = 'WORKORDER'
    LEFT JOIN loan_records sample_loan
           ON sample_loan.id = (SELECT l.id FROM loan_records l
                                 WHERE l.borrow_order_no = tro.borrow_order_no
                                 ORDER BY l.borrow_line_no LIMIT 1)
    LEFT JOIN users borrower ON borrower.id = COALESCE(tbo.borrower_id, sample_loan.borrower_id)
    JOIN users creator ON creator.id = tro.created_by
    LEFT JOIN users returner ON returner.id = tro.returner_id
    LEFT JOIN users updater
           ON updater.id = (SELECT rl.returned_by
                              FROM temp_return_lines rl
                             WHERE rl.order_no = tro.order_no AND rl.returned_at IS NOT NULL
                             ORDER BY rl.returned_at DESC, rl.line_no DESC
                             LIMIT 1)
   WHERE tro.warehouse_code = ?`;

const LINE_SQL = `
  SELECT rl.line_no, rl.returned_at, rl.actual_location, l.rfid,
         l.borrow_order_no, l.status AS loan_status, l.work_order_no AS loan_work_order_no,
         i.material_code AS item_code,
         COALESCE(m.description, '') AS description,
         COALESCE(m.unit, '') AS unit,
         COALESCE(creator.name, '') AS created_by_name,
         COALESCE(updater.name, '') AS updated_by_name,
         i.inventory_status, i.deleted_at, i.location_code
    FROM temp_return_lines rl
    JOIN loan_records l ON l.id = rl.loan_id
    JOIN temp_return_orders tro ON tro.order_no = rl.order_no
    JOIN inventory i ON i.rfid = l.rfid
    JOIN materials m ON m.code = i.material_code
    LEFT JOIN users creator ON creator.id = tro.created_by
    LEFT JOIN users updater ON updater.id = rl.returned_by
   WHERE rl.order_no = ?
   ORDER BY rl.line_no`;

function mapOrder(order, lines) {
  const createdAt = formatTime(order.created_at);
  const returnTime = formatTime(order.last_returned_at);
  const details = lines.map((row) => ({
    orderNo: String(order.order_no),
    lineNo: Number(row.line_no),
    status: row.returned_at ? 'RETURNED' : 'PENDING',
    rfid: String(row.rfid),
    itemCode: String(row.item_code),
    description: String(row.description),
    unit: String(row.unit),
    createdBy: String(row.created_by_name || ''),
    createdAt,
    updatedBy: String(row.updated_by_name || ''),
    updatedAt: formatTime(row.returned_at)
  }));
  const status = details.length && details.every((item) => item.status === 'RETURNED')
    ? 'RETURNED'
    : 'PENDING';
  return {
    orderNo: String(order.order_no),
    borrowOrderNo: str(order.borrow_order_no),
    status,
    workOrderNo: str(order.work_order_no),
    workshop: str(order.workshop),
    workGroup: str(order.work_group),
    borrower: str(order.borrower_name),
    returner: str(order.returner_name),
    returnTime,
    returnLocation: str(order.default_location),
    remark: str(order.remark),
    createdBy: str(order.created_by_name),
    createdAt,
    updatedBy: str(order.updated_by_name || order.created_by_name),
    updatedAt: returnTime || createdAt,
    details
  };
}

async function detail(connection, warehouseCode, orderNo) {
  const order = await queryOne(connection, `${ORDER_SQL} AND tro.order_no = ?`, [warehouseCode, orderNo]);
  if (!order) throw err.notFound('未找到临时归还单');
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

router.post('/temp-return/order/query', authenticate, requirePermission('tempReturn.read'), async (req, res) => {
  const body = req.body || {};
  const keyword = optionalString(body.keyword, 'keyword', 128);
  const status = optionalString(body.status, 'status', 32);
  if (status && !ORDER_STATUSES.includes(status)) throw err.validation('status 取值不合法');

  const needle = keyword ? keyword.toLowerCase() : null;
  const rows = (await loadOrders(req.auth.warehouseCode))
    .filter((entry) => {
      if (status && entry.order.status !== status) return false;
      if (needle && ![entry.order.borrowOrderNo, entry.order.workOrderNo, entry.order.borrower]
        .some((value) => value.toLowerCase().includes(needle))) return false;
      return true;
    })
    .sort((a, b) => b.sortTime.localeCompare(a.sortTime) ||
      a.order.orderNo.localeCompare(b.order.orderNo))
    .map((entry) => entry.order);

  return openPageResult(res, rows, body);
});

router.post('/temp-return/order/detail/query', authenticate, requirePermission('tempReturn.read'), async (req, res) => {
  const orderNo = requiredString((req.body || {}).orderNo, 'orderNo', 64);
  return sendSuccess(res, await detail(pool, req.auth.warehouseCode, orderNo), '成功');
});

router.post('/temp-return/confirm', authenticate, requirePermission('tempReturn.write'), async (req, res) => {
  const body = req.body || {};
  const orderNo = requiredString(body.orderNo, 'orderNo', 64);
  const lineNo = requiredInt(body.lineNo, 'lineNo');
  const rfid = requiredString(body.rfid, 'rfid', 128);
  const returner = requiredString(body.returner, 'returner', 100);
  const returnLocation = requiredString(body.returnLocation, 'returnLocation', 64);
  const workOrderNo = optionalString(body.workOrderNo, 'workOrderNo', 64).trim();
  const remark = optionalString(body.remark, 'remark', 1000).trim();

  const data = await withTransaction(async (connection) => {
    const returnerUser = await queryOne(
      connection,
      'SELECT id, name FROM users WHERE name = ? AND enabled = TRUE LIMIT 1',
      [returner]
    );
    if (!returnerUser) throw err.notFound('归还人未匹配到启用人员');

    const order = await queryOne(
      connection,
      'SELECT * FROM temp_return_orders WHERE order_no = ? AND warehouse_code = ? FOR UPDATE',
      [orderNo, req.auth.warehouseCode]
    );
    if (!order) throw err.notFound('未找到临时归还单');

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
    if (line.borrow_order_no !== order.borrow_order_no) {
      throw err.conflict('STATE_CONFLICT', '本件关联的借用单与归还单不一致');
    }
    if (str(order.work_order_no) && workOrderNo && str(order.work_order_no) !== workOrderNo) {
      throw err.conflict('STATE_CONFLICT', '工单号与已有借出记录不一致，不能替换');
    }
    if (line.loan_work_order_no && workOrderNo && line.loan_work_order_no !== workOrderNo) {
      throw err.conflict('STATE_CONFLICT', '工单号与已有借出记录不一致，不能替换');
    }
    if (line.returned_at) {
      if (line.actual_location === returnLocation) return detail(connection, req.auth.warehouseCode, orderNo);
      throw err.conflict('STATE_CONFLICT', '本件已按其他库位完成归还');
    }
    if (line.loan_status !== 'BORROWED') {
      throw err.conflict('STATE_CONFLICT', '本件借出记录不是待归还状态');
    }
    if (line.deleted_at) throw err.conflict('TOOL_BLOCKED', '当前工具已逻辑删除，不能归还');
    if (line.inventory_status !== '已借出') {
      throw err.conflict('STATE_CONFLICT', '库存状态不是已借出，不能归还');
    }

    let location;
    try {
      location = await findLocation(connection, returnLocation, req.auth.warehouseCode);
    } catch (error) {
      throw err.validation('归还库位无效');
    }

    await connection.query(
      `UPDATE temp_return_lines
          SET actual_location = ?, returned_at = UTC_TIMESTAMP(3),
              returned_by = ?, returner_id = ?
        WHERE order_no = ? AND line_no = ?`,
      [location, req.auth.userId, returnerUser.id, orderNo, lineNo]
    );
    await connection.query(
      `UPDATE temp_return_orders SET returner_id = ?, default_location = ?, remark = ? WHERE order_no = ?`,
      [returnerUser.id, location, remark, orderNo]
    );
    await connection.query(
      `UPDATE loan_records
          SET status = 'RETURNED', returned_at = UTC_TIMESTAMP(3), returner_id = ?
        WHERE id = ?`,
      [returnerUser.id, line.loan_id]
    );
    await connection.query(
      `INSERT INTO loan_events
         (id, loan_id, event_type, actor_id, occurred_at, warehouse_code, location_code)
       VALUES (?, ?, 'RETURN', ?, UTC_TIMESTAMP(3), ?, ?)`,
      [makeId('EVT'), line.loan_id, req.auth.userId, req.auth.warehouseCode, location]
    );
    // 登记归还后进入待上架，由其他上架任务确认实际货位后再恢复在库。
    await connection.query(
      `UPDATE inventory
          SET inventory_status = '待上架', location_code = NULL, updated_at = UTC_TIMESTAMP(3)
        WHERE rfid = ?`,
      [rfid]
    );
    await connection.query(
      `UPDATE overdue_alerts
          SET status = '已闭环', handling_status = '已处理', closed_at = UTC_TIMESTAMP(3)
        WHERE loan_id = ? AND closed_at IS NULL`,
      [line.loan_id]
    );

    const task = await queryOne(
      connection,
      `SELECT * FROM other_tasks
        WHERE task_kind = 'PUTAWAY' AND source_type = 'TEMPORARY' AND source_no = ? FOR UPDATE`,
      [orderNo]
    );
    let taskId;
    if (task) {
      taskId = task.id;
      if (task.closed_at) {
        await connection.query('UPDATE other_tasks SET closed_at = NULL WHERE id = ?', [taskId]);
      }
    } else {
      taskId = `OPUT-${orderNo}`;
      await connection.query(
        `INSERT INTO other_tasks
           (id, task_kind, source_type, source_no, warehouse_code, source_ready, source_date, created_at)
         VALUES (?, 'PUTAWAY', 'TEMPORARY', ?, ?, TRUE, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
        [taskId, orderNo, req.auth.warehouseCode]
      );
    }
    const existingTaskLine = await queryOne(
      connection,
      'SELECT line_no FROM other_task_lines WHERE task_id = ? AND rfid = ?',
      [taskId, rfid]
    );
    if (!existingTaskLine) {
      await connection.query(
        `INSERT INTO other_task_lines
           (task_id, line_no, rfid, warehouse_code, original_location, actual_location, completed_at, completed_by)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)`,
        [taskId, lineNo, rfid, req.auth.warehouseCode, line.location_code]
      );
    }

    await logAction(connection, req.auth, 'tempReturn', 'CONFIRM', {
      orderNo,
      lineNo,
      rfid,
      before: { inventoryStatus: line.inventory_status, returned: false },
      after: { inventoryStatus: '待上架', returned: true, location }
    });

    return detail(connection, req.auth.warehouseCode, orderNo);
  });

  return sendSuccess(res, data, '成功');
});

module.exports = router;

const mysql = require('mysql2/promise');
const config = require('../src/config');

const MOCK_COUNT = 10;
const FEATURED_RFIDS = ['GW0040002', 'GW0040003', 'GW0040004', 'GW0040005'];
const BORROWER_ID = 'DEMO_USER';
const STATUS_PLAN = [
  ['待处理', '提醒中', null],
  ['待处理', '提醒中', null],
  ['待处理', '提醒中', null],
  ['待处理', '提醒中', null],
  ['处理中', '已催还', null],
  ['处理中', '已催还', null],
  ['已处理', '已催还', null],
  ['已处理', '已催还', null],
  ['已处理', '已闭环', null],
  ['已处理', '已闭环', null]
];

const now = new Date();
const day = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(now.getTime() - n * day);

async function main() {
  const connection = await mysql.createConnection(config.db);
  try {
    const rfids = Array.from({ length: MOCK_COUNT }, (_, i) =>
      FEATURED_RFIDS[i] || `GW${String(i + 1).padStart(7, '0')}`
    );

    const [[inventoryCheck]] = await connection.query(
      `SELECT COUNT(*) AS total FROM inventory WHERE rfid IN (${rfids.map(() => '?').join(',')})`,
      rfids
    );
    if (inventoryCheck.total < MOCK_COUNT) {
      throw new Error('缺少 IF-002 mock 库存明细，请先运行 npm run db:mock:if002');
    }

    const [[userCheck]] = await connection.query(
      'SELECT COUNT(*) AS total FROM users WHERE id = ?',
      [BORROWER_ID]
    );
    if (!userCheck.total) {
      throw new Error('缺少演示用户 DEMO_USER，请先运行 npm run db:init');
    }

    const loanRows = [];
    const alertRows = [];

    for (let i = 0; i < MOCK_COUNT; i += 1) {
      const seq = String(i + 1).padStart(2, '0');
      const overdueDays = 1 + i * 3;
      const borrowedAt = daysAgo(overdueDays + 7);
      const dueAt = daysAgo(overdueDays);
      const [handlingStatus, alertStatus] = STATUS_PLAN[i];
      const closedAt = alertStatus === '已闭环' ? daysAgo(1) : null;

      loanRows.push([
        `MOCK_AL_LOAN${seq}`,
        'WORKORDER',
        `MOCK_AL_BO${seq}`,
        1,
        `MOCK_AL_WO${seq}`,
        rfids[i],
        BORROWER_ID,
        BORROWER_ID,
        borrowedAt,
        dueAt,
        'BORROWED',
        null,
        null
      ]);

      alertRows.push([
        `MOCK_ALARM${seq}`,
        `MOCK_AL_LOAN${seq}`,
        '超期未还',
        alertStatus,
        handlingStatus,
        dueAt,
        closedAt
      ]);
    }

    const loanPlaceholders = loanRows.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',');
    await connection.query(
      `INSERT INTO loan_records
         (id, origin_kind, borrow_order_no, borrow_line_no, work_order_no,
          rfid, borrower_id, operator_id, borrowed_at, due_at,
          status, returned_at, returner_id)
       VALUES ${loanPlaceholders}
       ON DUPLICATE KEY UPDATE
         origin_kind = VALUES(origin_kind),
         borrow_order_no = VALUES(borrow_order_no),
         borrow_line_no = VALUES(borrow_line_no),
         work_order_no = VALUES(work_order_no),
         rfid = VALUES(rfid),
         borrower_id = VALUES(borrower_id),
         operator_id = VALUES(operator_id),
         borrowed_at = VALUES(borrowed_at),
         due_at = VALUES(due_at),
         status = VALUES(status),
         returned_at = VALUES(returned_at),
         returner_id = VALUES(returner_id)`,
      loanRows.flat()
    );

    const alertPlaceholders = alertRows.map(() => '(?,?,?,?,?,?,?)').join(',');
    await connection.query(
      `INSERT INTO overdue_alerts
         (alert_id, loan_id, alert_type, status, handling_status, created_at, closed_at)
       VALUES ${alertPlaceholders}
       ON DUPLICATE KEY UPDATE
         loan_id = VALUES(loan_id),
         alert_type = VALUES(alert_type),
         status = VALUES(status),
         handling_status = VALUES(handling_status),
         created_at = VALUES(created_at),
         closed_at = VALUES(closed_at)`,
      alertRows.flat()
    );

    const [[countRow]] = await connection.query(
      "SELECT COUNT(*) AS total FROM overdue_alerts WHERE alert_id LIKE 'MOCK_ALARM%'"
    );
    console.log(`IF-005 mock 告警写入完成：${countRow.total} 条`);
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error('IF-005 mock 告警写入失败：', error.message);
  process.exitCode = 1;
});

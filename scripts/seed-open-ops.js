const crypto = require('crypto');
const mysql = require('mysql2/promise');
const config = require('../src/config');

const WAREHOUSE = 'DEMO_WH';
const LOCATIONS = ['DEMO_A01', 'DEMO_A02', 'DEMO_A03'];
const MATERIALS = ['DEMO_M01', 'DEMO_M02', 'DEMO_M03'];
const BORROWER = 'DEMO_USER';
const CREATOR = 'ADMIN_USER';
const DAY = 24 * 60 * 60 * 1000;

const daysAgo = (n) => new Date(Date.now() - n * DAY);
const daysLater = (n) => new Date(Date.now() + n * DAY);
const sqlTime = (date) => date.toISOString().slice(0, 19).replace('T', ' ');
const sqlDate = (date) => date.toISOString().slice(0, 10);
const hashOf = (value) => Buffer.from(crypto.createHash('sha256').update(value).digest());
const pad = (n, width = 3) => String(n).padStart(width, '0');

let rfidSeq = 0;
const inventory = new Map();

function takeRfid(status, options = {}) {
  rfidSeq += 1;
  const rfid = `OP-R-${pad(rfidSeq, 4)}`;
  inventory.set(rfid, {
    status,
    condition: options.condition || '好件',
    location: options.location === undefined ? LOCATIONS[(rfidSeq - 1) % LOCATIONS.length] : options.location,
    nextInspection: options.nextInspection || null
  });
  return rfid;
}

async function insertMany(connection, table, columns, rows) {
  if (!rows.length) return;
  const placeholders = rows[0].map(() => '?').join(',');
  const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES ${rows.map(() => `(${placeholders})`).join(',')}
    ON DUPLICATE KEY UPDATE ${columns[0]} = ${columns[0]}`;
  await connection.query(sql, rows.flat());
}

async function main() {
  const connection = await mysql.createConnection(config.db);
  try {
    const workOrders = [];
    const borrowOrders = [];
    const returnOrders = [];
    const loanRecords = [];
    const returnLines = [];
    const putawayOrders = [];
    const putawayLines = [];
    const otherTasks = [];
    const otherTaskLines = [];
    const reservations = [];
    const tempBorrowOrders = [];
    const tempBorrowLines = [];
    const tempReturnOrders = [];
    const tempReturnLines = [];

    // 1. 其他拣选：覆盖 5 种来源与 4 种状态
    const pickDefs = [
      ['OP-PICK-001', 'TEMPORARY', 'OP-TB-MOCK-001', 0, false, 1],
      ['OP-PICK-002', 'TEMPORARY', 'OP-TB-MOCK-002', 1, false, 2],
      ['OP-PICK-003', 'INSPECTION', 'OP-INSP-001', 0, false, 3],
      ['OP-PICK-004', 'REPAIR', 'OP-REP-001', 1, false, 4],
      ['OP-PICK-005', 'SCRAP', 'OP-SCR-001', 3, false, 5],
      ['OP-PICK-006', 'RETURN', 'OP-RET-001', 3, false, 6],
      ['OP-PICK-007', 'INSPECTION', 'OP-INSP-002', 1, true, 7],
      ['OP-PICK-008', 'REPAIR', 'OP-REP-002', 0, false, 8]
    ];
    const pickAfter = {
      TEMPORARY: '已备货', INSPECTION: '已送检', REPAIR: '已送修', SCRAP: '已报废', RETURN: '已退货'
    };
    for (const [taskNo, sourceType, sourceNo, pickedCount, closed, ago] of pickDefs) {
      const createdAt = sqlTime(daysAgo(ago));
      otherTasks.push([taskNo, 'PICKING', sourceType, sourceNo, WAREHOUSE, 1,
        createdAt, closed ? sqlTime(daysAgo(ago - 1)) : null, createdAt]);
      for (let line = 1; line <= 3; line += 1) {
        const picked = line <= pickedCount;
        const condition = sourceType === 'SCRAP' ? '坏件' : '好件';
        const rfid = takeRfid(picked ? pickAfter[sourceType] : '待拣选', { condition });
        const location = LOCATIONS[(line - 1) % LOCATIONS.length];
        otherTaskLines.push([taskNo, line, rfid, WAREHOUSE, location, null,
          picked ? sqlTime(daysAgo(ago - 1)) : null, picked ? CREATOR : null]);
        reservations.push([rfid,
          sourceType === 'TEMPORARY' ? 'TEMPORARY' : 'OTHER_PICKING',
          sourceType === 'TEMPORARY' ? sourceNo : taskNo, line, createdAt]);
      }
    }

    // 2. 其他上架：覆盖 5 种来源与 4 种状态
    const putawayDefs = [
      ['OP-PUT-001', 'TEMPORARY', 'OP-TR-MOCK-001', 0, true, false, 1],
      ['OP-PUT-002', 'TEMPORARY', 'OP-TR-MOCK-002', 1, true, false, 2],
      ['OP-PUT-003', 'INSPECTION', 'OP-INSP-BACK-001', 0, false, false, 3],
      ['OP-PUT-004', 'REPAIR', 'OP-REP-BACK-001', 3, true, false, 4],
      ['OP-PUT-005', 'SCRAP', 'OP-SCR-BACK-001', 1, true, true, 5],
      ['OP-PUT-006', 'RETURN', 'OP-RET-BACK-001', 1, true, false, 6],
      ['OP-PUT-007', 'INSPECTION', 'OP-INSP-BACK-002', 0, true, false, 7],
      ['OP-PUT-008', 'TEMPORARY', 'OP-TR-MOCK-003', 3, true, false, 8]
    ];
    for (const [taskNo, sourceType, sourceNo, doneCount, ready, closed, ago] of putawayDefs) {
      const createdAt = sqlTime(daysAgo(ago));
      otherTasks.push([taskNo, 'PUTAWAY', sourceType, sourceNo, WAREHOUSE, ready ? 1 : 0,
        createdAt, closed ? sqlTime(daysAgo(ago - 1)) : null, createdAt]);
      for (let line = 1; line <= 3; line += 1) {
        const done = line <= doneCount;
        const location = LOCATIONS[(line - 1) % LOCATIONS.length];
        const rfid = takeRfid(done ? '在库' : '待上架', { location });
        otherTaskLines.push([taskNo, line, rfid, WAREHOUSE, location,
          done ? location : null, done ? sqlTime(daysAgo(ago - 1)) : null, done ? CREATOR : null]);
      }
    }

    // 3. 常规归还上架：覆盖 PENDING / COMPLETED / DAMAGED / PENDING_INSPECTION
    const returnPlans = [
      ['PENDING', 'PENDING', 'PENDING'],
      ['COMPLETED', 'PENDING', 'DAMAGED'],
      ['COMPLETED', 'PENDING_INSPECTION', 'PENDING'],
      ['COMPLETED', 'COMPLETED', 'COMPLETED'],
      ['COMPLETED', 'COMPLETED', 'DAMAGED'],
      ['COMPLETED', 'PENDING_INSPECTION', 'PENDING_INSPECTION']
    ];
    returnPlans.forEach((statuses, index) => {
      const k = pad(index + 1);
      const ago = index + 1;
      const workOrderNo = `OP-WO-RP-${k}`;
      const borrowOrderNo = `OP-BO-RP-${k}`;
      const returnOrderNo = `OP-RT-RP-${k}`;
      const orderNo = `OP-RP-${k}`;
      const createdAt = sqlTime(daysAgo(ago));
      const returnedAt = sqlTime(daysAgo(ago - 1));

      workOrders.push([workOrderNo, 'DEMO_ORG', `演示车间${k}`, `演示班组${k}`, createdAt]);
      borrowOrders.push([borrowOrderNo, workOrderNo, BORROWER, CREATOR, createdAt]);
      returnOrders.push([returnOrderNo, borrowOrderNo, BORROWER, returnedAt, CREATOR, returnedAt]);

      const done = statuses.filter((s) => s === 'COMPLETED').length;
      const orderStatus = done === 3 ? '已上架' : done > 0 ? '部分上架' : '待上架';
      putawayOrders.push([orderNo, 'WORKORDER_RETURN', null, returnOrderNo, WAREHOUSE,
        orderStatus, CREATOR, createdAt]);

      statuses.forEach((status, lineIdx) => {
        const lineNo = lineIdx + 1;
        const loanId = `OP-LOAN-RP-${k}-${lineNo}`;
        const condition = status === 'DAMAGED' ? '坏件' : '好件';
        const location = LOCATIONS[lineIdx % LOCATIONS.length];
        const nextInspection = status === 'PENDING_INSPECTION'
          ? sqlDate(daysLater(15)) : null;
        const rfid = takeRfid(status === 'COMPLETED' ? '在库' : '待上架', {
          condition,
          location,
          nextInspection
        });
        loanRecords.push([loanId, 'WORKORDER', borrowOrderNo, lineNo, workOrderNo, rfid,
          BORROWER, BORROWER, sqlTime(daysAgo(ago + 7)), sqlTime(daysAgo(ago)),
          'RETURNED', returnedAt, BORROWER]);
        returnLines.push([returnOrderNo, lineNo, rfid, loanId, returnedAt, BORROWER]);
        putawayLines.push([orderNo, lineNo, null, null, returnOrderNo, lineNo, rfid,
          WAREHOUSE, location, status === 'COMPLETED' ? location : null,
          status === 'COMPLETED' ? returnedAt : null,
          status === 'COMPLETED' ? BORROWER : null]);
      });
    });

    // 4. 临时借用 + 关联其他拣选 + 自动生成的临时归还单
    const borrowPlans = [
      { picked: [0, 0, 0], borrowed: [0, 0, 0], returned: [] },
      { picked: [1, 1, 1], borrowed: [0, 0, 0], returned: [] },
      { picked: [1, 1, 1], borrowed: [1, 1, 0], returned: [] },
      { picked: [1, 1, 1], borrowed: [1, 1, 1], returned: [1] },
      { picked: [1, 1, 1], borrowed: [1, 1, 1], returned: [1, 2] },
      { picked: [1, 1, 1], borrowed: [1, 1, 1], returned: [1, 2, 3] }
    ];
    borrowPlans.forEach((plan, index) => {
      const k = pad(index + 1);
      const ago = index + 1;
      const orderNo = `OP-TB-${k}`;
      const taskNo = `OP-PICK-TB-${k}`;
      const workOrderNo = `OP-WO-TB-${k}`;
      const returnOrderNo = `OP-TR-${k}`;
      const createdAt = sqlTime(daysAgo(ago));
      const borrowedCount = plan.borrowed.filter(Boolean).length;
      const orderStatus = borrowedCount === 3 ? 'BORROWED' : 'PENDING';

      workOrders.push([workOrderNo, 'DEMO_ORG', `临时借用车间${k}`, `临时借用班组${k}`, createdAt]);
      otherTasks.push([taskNo, 'PICKING', 'TEMPORARY', orderNo, WAREHOUSE, 1,
        createdAt, null, createdAt]);
      tempBorrowOrders.push([orderNo, `00000000-0000-4000-8000-${pad(index + 1, 12)}`,
        hashOf(`open-ops-temp-borrow-${orderNo}`), workOrderNo, BORROWER,
        `临时借用车间${k}`, `临时借用班组${k}`, `演示临时借用单 ${k}`,
        WAREHOUSE, CREATOR, createdAt]);
      if (borrowedCount) {
        tempReturnOrders.push([returnOrderNo, 'TEMPORARY', orderNo, workOrderNo,
          null, null, `由临时借出单 ${orderNo} 自动生成`, WAREHOUSE, CREATOR, createdAt]);
      }

      plan.picked.forEach((picked, lineIdx) => {
        const lineNo = lineIdx + 1;
        const borrowed = Boolean(plan.borrowed[lineIdx]);
        const returned = plan.returned.includes(lineNo);
        const location = LOCATIONS[lineIdx % LOCATIONS.length];
        const status = borrowed ? '已借出' : picked ? '已备货' : '待拣选';
        const rfid = takeRfid(returned ? '待上架' : status, { location });
        const pickedAt = picked ? sqlTime(daysAgo(ago - 1)) : null;
        const borrowedAt = borrowed ? sqlTime(daysAgo(ago - 1)) : null;

        otherTaskLines.push([taskNo, lineNo, rfid, WAREHOUSE, location, null,
          pickedAt, picked ? BORROWER : null]);
        tempBorrowLines.push([orderNo, lineNo, rfid, borrowedAt, borrowed ? BORROWER : null]);
        if (!borrowed) {
          reservations.push([rfid, 'TEMPORARY', orderNo, lineNo, createdAt]);
        } else {
          const loanId = `OP-LOAN-TB-${k}-${lineNo}`;
          loanRecords.push([loanId, 'TEMPORARY', orderNo, lineNo, workOrderNo, rfid,
            BORROWER, BORROWER, borrowedAt, sqlTime(daysLater(7 - ago)),
            returned ? 'RETURNED' : 'BORROWED',
            returned ? sqlTime(daysAgo(ago - 2)) : null,
            returned ? BORROWER : null]);
          tempReturnLines.push([returnOrderNo, lineNo, loanId, WAREHOUSE,
            returned ? location : null,
            returned ? sqlTime(daysAgo(ago - 2)) : null,
            returned ? BORROWER : null,
            returned ? BORROWER : null]);
        }
      });
      if (plan.returned.length) {
        const putawayTaskNo = `OP-PUT-TR-${k}`;
        const putawayCreated = sqlTime(daysAgo(ago - 2));
        otherTasks.push([putawayTaskNo, 'PUTAWAY', 'TEMPORARY', returnOrderNo, WAREHOUSE,
          1, putawayCreated, null, putawayCreated]);
        plan.returned.forEach((lineNo) => {
          const lineIdx = lineNo - 1;
          const location = LOCATIONS[lineIdx % LOCATIONS.length];
          const rfid = `OP-R-${pad(67 + index * 3 + lineIdx, 4)}`;
          const done = k === '006';
          otherTaskLines.push([putawayTaskNo, lineNo, rfid, WAREHOUSE, location,
            done ? location : null,
            done ? sqlTime(daysAgo(ago - 3)) : null,
            done ? BORROWER : null]);
        });
      }
    });

    // 5. 独立临时归还单：补充已归还状态和跨页样本
    for (let index = 0; index < 2; index += 1) {
      const k = pad(index + 1);
      const ago = index + 2;
      const borrowOrderNo = `OP-TB-MOCK-${k}`;
      const returnOrderNo = `OP-TR-RET-${k}`;
      const putawayTaskNo = `OP-PUT-TRM-${k}`;
      const createdAt = sqlTime(daysAgo(ago + 1));
      const returnedAt = sqlTime(daysAgo(ago));
      tempReturnOrders.push([returnOrderNo, 'TEMPORARY', borrowOrderNo, `OP-WO-TRM-${k}`,
        BORROWER, LOCATIONS[0], `演示临时归还单 ${k}`, WAREHOUSE, CREATOR, createdAt]);
      otherTasks.push([putawayTaskNo, 'PUTAWAY', 'TEMPORARY', returnOrderNo, WAREHOUSE,
        1, returnedAt, null, returnedAt]);
      for (let line = 1; line <= 3; line += 1) {
        const loanId = `OP-LOAN-TRM-${k}-${line}`;
        const location = LOCATIONS[(line - 1) % LOCATIONS.length];
        const rfid = takeRfid('待上架', { location });
        loanRecords.push([loanId, 'TEMPORARY', borrowOrderNo, line, `OP-WO-TRM-${k}`, rfid,
          BORROWER, BORROWER, sqlTime(daysAgo(ago + 8)), sqlTime(daysAgo(ago + 1)),
          'RETURNED', returnedAt, BORROWER]);
        tempReturnLines.push([returnOrderNo, line, loanId, WAREHOUSE, location,
          returnedAt, BORROWER, BORROWER]);
        otherTaskLines.push([putawayTaskNo, line, rfid, WAREHOUSE, location,
          line === 1 ? location : null,
          line === 1 ? sqlTime(daysAgo(ago - 1)) : null,
          line === 1 ? BORROWER : null]);
      }
    }

    await insertMany(connection, 'work_orders',
      ['order_no', 'organization_code', 'workshop', 'team', 'planned_at'], workOrders);
    await insertMany(connection, 'borrow_orders',
      ['order_no', 'work_order_no', 'borrower_id', 'created_by', 'created_at'], borrowOrders);
    await insertMany(connection, 'return_orders',
      ['order_no', 'borrow_order_no', 'returner_id', 'returned_at', 'created_by', 'created_at'], returnOrders);

    await insertMany(connection, 'inventory',
      ['rfid', 'material_code', 'batch_no', 'warehouse_code', 'location_code', 'inventory_status',
        'tool_condition', 'fault_description', 'first_inspection_date', 'next_inspection_date',
        'deleted_at', 'created_at', 'updated_at'],
      [...inventory.entries()].map(([rfid, item], index) => [
        rfid,
        MATERIALS[index % MATERIALS.length],
        `OP-BATCH-${pad((index % 3) + 1, 2)}`,
        WAREHOUSE,
        item.location,
        item.status,
        item.condition,
        null,
        sqlDate(daysAgo(10)),
        item.nextInspection,
        null,
        sqlTime(daysAgo(10)),
        sqlTime(daysAgo(1))
      ]));

    await insertMany(connection, 'loan_records',
      ['id', 'origin_kind', 'borrow_order_no', 'borrow_line_no', 'work_order_no', 'rfid',
        'borrower_id', 'operator_id', 'borrowed_at', 'due_at', 'status', 'returned_at', 'returner_id'],
      loanRecords);
    await insertMany(connection, 'return_lines',
      ['order_no', 'line_no', 'rfid', 'loan_id', 'returned_at', 'returner_id'], returnLines);
    await insertMany(connection, 'putaway_orders',
      ['order_no', 'origin_kind', 'inbound_order_no', 'return_order_no', 'warehouse_code',
        'status', 'created_by', 'created_at'], putawayOrders);
    await insertMany(connection, 'putaway_lines',
      ['order_no', 'line_no', 'inbound_order_no', 'inbound_line_no', 'return_order_no',
        'return_line_no', 'rfid', 'warehouse_code', 'recommended_location', 'actual_location',
        'putaway_at', 'putaway_by'], putawayLines);
    await insertMany(connection, 'other_tasks',
      ['id', 'task_kind', 'source_type', 'source_no', 'warehouse_code', 'source_ready',
        'source_date', 'closed_at', 'created_at'], otherTasks);
    await insertMany(connection, 'other_task_lines',
      ['task_id', 'line_no', 'rfid', 'warehouse_code', 'original_location', 'actual_location',
        'completed_at', 'completed_by'], otherTaskLines);
    await insertMany(connection, 'inventory_reservations',
      ['rfid', 'owner_kind', 'owner_order_no', 'owner_line_no', 'reserved_at'], reservations);
    await insertMany(connection, 'temp_borrow_orders',
      ['order_no', 'request_id', 'request_hash', 'work_order_no', 'borrower_id', 'workshop',
        'team', 'remark', 'warehouse_code', 'created_by', 'created_at'], tempBorrowOrders);
    await insertMany(connection, 'temp_borrow_lines',
      ['order_no', 'line_no', 'rfid', 'borrowed_at', 'borrowed_by'], tempBorrowLines);
    await insertMany(connection, 'temp_return_orders',
      ['order_no', 'origin_kind', 'borrow_order_no', 'work_order_no', 'returner_id',
        'default_location', 'remark', 'warehouse_code', 'created_by', 'created_at'], tempReturnOrders);
    await insertMany(connection, 'temp_return_lines',
      ['order_no', 'line_no', 'loan_id', 'warehouse_code', 'actual_location', 'returned_at',
        'returned_by', 'returner_id'], tempReturnLines);

    console.log(`演示数据写入完成：库存 ${inventory.size} 件，其他拣选 ${pickDefs.length} 单，` +
      `其他上架 ${putawayDefs.length} 单，归还上架 ${returnPlans.length} 单，` +
      `临时借还 ${borrowPlans.length} 单`);
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

// 工器具库对接 mock 数据：字段、枚举、时间格式与编码口径按《工器具库对接-接口文档.md》执行。
const WAREHOUSE_NAME = '工器具浒墅关库';
const GATE_POINT = `${WAREHOUSE_NAME} 1 号门`;

const TOOLS = [
  {
    rfidCode: 'GW0040002',
    materialCode: '270000000002',
    materialDesc: '扭矩扳手 5-50N·m',
    unit: '把',
    category: '工器具',
    locator: 'A-01-02',
    stockStatus: '在库',
    qualityStatus: '好件',
    faultDesc: null,
    needCheck: true,
    checkCycle: '12 个月',
    nextCheckDate: '2027-04-01 09:00:00',
    lastStocktakeTime: '2026-12-01 10:00:00',
    lastUpdateTime: '2026-12-08 17:35:00'
  },
  {
    rfidCode: 'GW0040003',
    materialCode: '270000000003',
    materialDesc: '绝缘扳手 10mm',
    unit: '把',
    category: '工器具',
    locator: 'A-01-03',
    stockStatus: '借出',
    qualityStatus: '好件',
    faultDesc: null,
    needCheck: true,
    checkCycle: '6 个月',
    nextCheckDate: '2027-03-01 09:00:00',
    lastStocktakeTime: '2026-12-01 10:00:00',
    lastUpdateTime: '2026-12-07 16:20:00'
  },
  {
    rfidCode: 'GW0040004',
    materialCode: '270000000004',
    materialDesc: '数字万用表 通用型',
    unit: '台',
    category: '仪表',
    locator: 'B-01-01',
    stockStatus: '送检',
    qualityStatus: '好件',
    faultDesc: null,
    needCheck: true,
    checkCycle: '12 个月',
    nextCheckDate: '2026-12-20 09:00:00',
    lastStocktakeTime: '2026-12-02 11:00:00',
    lastUpdateTime: '2026-12-06 14:10:00'
  },
  {
    rfidCode: 'GW0040005',
    materialCode: '280000000001',
    materialDesc: '力矩测试仪 0-100N·m',
    unit: '台',
    category: '仪表',
    locator: 'B-01-02',
    stockStatus: '在库',
    qualityStatus: '好件',
    faultDesc: null,
    needCheck: false,
    checkCycle: null,
    nextCheckDate: null,
    lastStocktakeTime: '2026-12-02 11:00:00',
    lastUpdateTime: '2026-12-05 09:45:00'
  }
];

const BORROW_ROWS = TOOLS.flatMap((tool, index) => {
  const seq = String(index + 1).padStart(3, '0');
  const rows = [{
    flowNo: `LS20261208${seq}`,
    orderType: '工器具借用单',
    orderNo: `JY20261208${seq}`,
    workOrderNo: `GD20261208${seq}`,
    rfidCode: tool.rfidCode,
    batchNo: 'PC20261208001',
    materialCode: tool.materialCode,
    materialDesc: tool.materialDesc,
    unit: tool.unit,
    bizType: '借出',
    keeperName: '苏晨',
    workerName: '赵伟',
    eventTime: '2026-12-08 09:05:00',
    warehouseName: WAREHOUSE_NAME,
    locator: tool.locator
  }];
  if (tool.stockStatus === '在库') {
    rows.push({
      flowNo: `LS20261209${seq}`,
      orderType: '工器具归还单',
      orderNo: `GH20261209${seq}`,
      workOrderNo: `GD20261208${seq}`,
      rfidCode: tool.rfidCode,
      batchNo: 'PC20261208001',
      materialCode: tool.materialCode,
      materialDesc: tool.materialDesc,
      unit: tool.unit,
      bizType: '归还',
      keeperName: '苏晨',
      workerName: '赵伟',
      eventTime: '2026-12-09 10:20:00',
      warehouseName: WAREHOUSE_NAME,
      locator: tool.locator
    });
  }
  return rows;
});

const GATE_ROWS = TOOLS.map((tool, index) => ({
  gateRecordNo: `MJ20261208${String(index + 1).padStart(3, '0')}`,
  direction: index % 2 === 0 ? '出库' : '入库',
  gatePoint: GATE_POINT,
  passTime: '2026-12-08 09:07:00',
  rfidCode: tool.rfidCode,
  materialCode: tool.materialCode,
  materialDesc: tool.materialDesc,
  unit: tool.unit,
  stockStatus: tool.stockStatus,
  checkResult: tool.rfidCode === 'GW0040005' ? '异常告警' : '正常放行',
  createTime: '2026-12-08 09:07:05'
}));

const ALARM_ROWS = TOOLS.map((tool, index) => {
  const gateAlarm = tool.rfidCode === 'GW0040005';
  return {
    alarmId: `ALM20261209${String(index + 1).padStart(3, '0')}`,
    alarmType: gateAlarm ? '门禁异常' : '超期未还',
    workOrderNo: `GD20261120${String(index + 1).padStart(3, '0')}`,
    borrowNo: `JY20261120${String(index + 1).padStart(3, '0')}`,
    borrower: '赵伟',
    rfidCode: tool.rfidCode,
    materialCode: tool.materialCode,
    materialDesc: tool.materialDesc,
    borrowTime: '2026-11-20 09:30:00',
    shouldReturnTime: '2026-12-05 18:00:00',
    overdueDays: gateAlarm ? null : 4,
    handleStatus: ['待处理', '处理中', '已处理', '已关闭'][index],
    happenTime: gateAlarm ? '2026-12-08 09:07:05' : '2026-12-09 08:00:00',
    alarmContent: gateAlarm
      ? `${tool.materialDesc}（${tool.rfidCode}）门禁异常告警`
      : `${tool.materialDesc}（${tool.rfidCode}）超期 4 天仍未归还`
  };
});

const TRACE_ROWS = TOOLS.flatMap((tool, index) => {
  const lineNo = String(index + 1);
  const orderNo = `JY20261208${String(index + 1).padStart(3, '0')}`;
  const workOrderNo = `GD20261208${String(index + 1).padStart(3, '0')}`;
  const base = {
    rfidCode: tool.rfidCode,
    orderNo,
    workOrderNo,
    lineNo,
    batchNo: 'PC20261208001',
    materialCode: tool.materialCode,
    materialDesc: tool.materialDesc,
    unit: tool.unit,
    keeperName: '苏晨',
    workerName: '赵伟',
    locator: tool.locator
  };
  return [
    { ...base, eventType: '拣选', gatePoint: null, eventTime: '2026-12-08 08:50:00' },
    { ...base, eventType: '出门', gatePoint: GATE_POINT, eventTime: '2026-12-08 09:07:00' },
    { ...base, eventType: '借用', gatePoint: null, eventTime: '2026-12-08 09:10:00' }
  ];
});

const USER_ROWS = [
  {
    userName: '苏晨',
    userAccount: 'suchen',
    jobNo: '100006',
    phone: '13800001006',
    orgName: '电气一班',
    position: '材料员',
    parentOrgName: '电客车架大修一车间',
    status: '正常',
    role: '材料员'
  },
  {
    userName: '赵伟',
    userAccount: 'zhaowei',
    jobNo: '100001',
    phone: '13800001001',
    orgName: '电气一班',
    position: '电气检修工',
    parentOrgName: '电客车架大修一车间',
    status: '正常',
    role: '班组人员'
  }
];

const ORG_ROWS = [
  {
    orgCode: '100000001',
    orgName: '大修分公司',
    parentOrgCode: null,
    parentOrgName: null
  },
  {
    orgCode: '100000002',
    orgName: '电客车架大修中心',
    parentOrgCode: '100000001',
    parentOrgName: '大修分公司'
  },
  {
    orgCode: '100000010',
    orgName: '电气一班',
    parentOrgCode: '100000002',
    parentOrgName: '电客车架大修中心'
  }
];

const WORK_ORDER_LINES = TOOLS.map((tool, index) => ({
  lineNo: String(index + 1),
  materialCode: tool.materialCode,
  toolName: tool.materialDesc.split(' ')[0],
  spec: tool.materialDesc.includes(' ') ? tool.materialDesc.split(' ').slice(1).join(' ') : null,
  qty: 1,
  unit: tool.unit
}));

const MATERIAL_ROWS = TOOLS.map((tool) => ({
  materialCode: tool.materialCode,
  materialDesc: tool.materialDesc,
  unit: tool.unit,
  largeCategory: tool.category === '仪表' ? '量具仪表' : '工器具',
  category: null,
  categoryDesc: null
}));

const TRANSFER_LINES = TOOLS.map((tool, index) => ({
  lineNo: String(index + 1),
  materialCode: tool.materialCode,
  materialDesc: tool.materialDesc,
  qty: 1,
  unit: tool.unit
}));

const PUTAWAY_STATUS_CYCLE = ['待上架', '部分上架', '已上架'];

const PUTAWAY_ORDERS = Array.from({ length: 30 }, (_, index) => {
  const seq = String(index + 1).padStart(3, '0');
  const status = PUTAWAY_STATUS_CYCLE[index % PUTAWAY_STATUS_CYCLE.length];
  const totalCount = 3;
  const completedCount = status === '已上架' ? totalCount : status === '待上架' ? 0 : 1;
  return {
    inboundOrderNo: `MOCK_RK${seq}`,
    orderNo: `MOCK_PA${seq}`,
    status,
    operator: status === '待上架' ? '' : '苏晨',
    putawayTime: status === '待上架' ? '' : '2026-12-09 10:20:00',
    warehouse: WAREHOUSE_NAME,
    completedCount,
    totalCount
  };
});

const PUTAWAY_LINES_BY_ORDER = new Map();

function putawayNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date()).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function canonicalLineNo(lineNo) {
  return /^\d+$/.test(String(lineNo)) ? String(Number(lineNo)) : String(lineNo);
}

function putawayLines(orderNo) {
  const order = PUTAWAY_ORDERS.find((item) => item.orderNo === orderNo);
  if (!order) return [];
  if (!PUTAWAY_LINES_BY_ORDER.has(orderNo)) {
    PUTAWAY_LINES_BY_ORDER.set(orderNo, Array.from({ length: order.totalCount }, (_, index) => {
      const tool = TOOLS[index % TOOLS.length];
      const completed = index < order.completedCount;
      return {
        orderNo,
        inboundLineNo: String(index + 1),
        lineNo: String(index + 1),
        status: completed ? '在库' : '待上架',
        batchNo: 'PC20261209001',
        rfid: tool.rfidCode,
        itemCode: tool.materialCode,
        description: tool.materialDesc,
        unit: tool.unit,
        warehouse: WAREHOUSE_NAME,
        actualLocation: completed ? tool.locator : null,
        putawayBy: completed ? order.operator : null,
        putawayTime: completed ? order.putawayTime : null
      };
    }));
  }
  return copy(PUTAWAY_LINES_BY_ORDER.get(orderNo)).map(
    ({ actualLocation, putawayBy, putawayTime, ...line }) => line
  );
}

// 上架确认内存态：与 DB 接口保持一致的逐行结果、同货位幂等和单据状态汇总。
function putawayConfirm(orderNo, location, items, operatorName) {
  const order = PUTAWAY_ORDERS.find((item) => item.orderNo === orderNo);
  if (!order || order.status === '异常') return null;
  putawayLines(orderNo);
  const lines = PUTAWAY_LINES_BY_ORDER.get(orderNo);
  const now = putawayNow();
  let changed = false;

  const results = items.map((item) => {
    const line = lines.find((entry) => canonicalLineNo(entry.lineNo) === item.key);
    if (!line) {
      return { lineNo: item.lineNo, success: false, message: '上架行号不存在，请刷新明细' };
    }
    if (line.rfid !== item.rfid) {
      return { lineNo: item.lineNo, success: false, message: '标签与上架明细不匹配，请核对工具' };
    }
    if (line.status === '在库') {
      if (line.actualLocation === location) return { lineNo: item.lineNo, success: true };
      return { lineNo: item.lineNo, success: false, message: '本件已上架至其他货位，请刷新明细' };
    }

    line.status = '在库';
    line.actualLocation = location;
    line.putawayBy = operatorName;
    line.putawayTime = now;
    const tool = TOOLS.find((entry) => entry.rfidCode === line.rfid);
    if (tool) {
      tool.stockStatus = '在库';
      tool.locator = location;
      tool.lastUpdateTime = now;
    }
    changed = true;
    return { lineNo: item.lineNo, success: true };
  });

  if (changed) {
    const completedCount = lines.filter((line) => line.status === '在库').length;
    order.completedCount = completedCount;
    order.status = completedCount === lines.length
      ? '已上架'
      : completedCount === 0 ? '待上架' : '部分上架';
    order.operator = operatorName || order.operator;
    order.putawayTime = now;
  }
  return { order: { ...order }, results };
}

function updateQuality(rfidCode, qualityStatus) {
  const tool = TOOLS.find((entry) => entry.rfidCode === rfidCode);
  if (!tool) return null;
  tool.qualityStatus = qualityStatus;
  tool.lastUpdateTime = putawayNow();
  return { ...tool };
}

// 拣选 mock：字段、状态码与时间格式对齐前端 feature/picking 的 Model.kt。
// 借用单号 + 拣选单号共同定位单据；明细初始为未拣选，确认后按明细状态汇总单据状态。
const PICKING_RFID_BINDINGS = {
  '475730303430303034000000': 'GW0040004',
  '475730303430303035000000': 'GW0040005',
  '475730303430303033000000': 'GW0040003',
  '475730303430303032000000': 'GW0040002'
};

// 反向关系：拣选明细直接返回 EPC 与 RFID 对应关系，PDA 可在本地匹配，避免高频扫描请求。
const PICKING_EPC_BY_RFID = Object.fromEntries(
  Object.entries(PICKING_RFID_BINDINGS).map(([epc, rfid]) => [rfid, epc])
);

function pickingDetail(orderNo, lineNo, rfid, itemCode, description, unit, batchNo, warehouse, location, time) {
  return {
    orderNo,
    lineNo,
    rfid,
    itemCode,
    description,
    unit,
    batchNo,
    warehouse,
    location,
    createdBy: '材料员',
    createdAt: time,
    updatedBy: '材料员',
    updatedAt: time,
    status: 'UNPICKED'
  };
}

function pickingOrder(borrowOrderNo, orderNo, workshop, workGroup, borrower, plannedDate, time, details) {
  return {
    borrowOrderNo,
    orderNo,
    workshop,
    workGroup,
    borrower,
    plannedDate,
    createdBy: '材料员',
    createdAt: time,
    updatedBy: '材料员',
    updatedAt: time,
    status: 'UNPICKED',
    details
  };
}

const PICKING_ORDERS = [
  pickingOrder('JJ20261111001', 'JC20261028001', '架大修一车间', '电气一班', '张三', '2026-11-11 09:30', '2026-11-11 08:00', [
    pickingDetail('JC20261028001', 1, 'E280 0001', 'GJ-001', '绝缘扳手', '件', 'PC001', '中心工具库', 'A1-1', '2026-11-11 08:00'),
    pickingDetail('JC20261028001', 2, 'GW0040002', 'GJ-002', '数字万用表', '件', 'PC001', '中心工具库', 'A1-2', '2026-11-11 08:00'),
    pickingDetail('JC20261028001', 3, 'GW0040003', 'GJ-003', '游标卡尺', '件', 'PC002', '中心工具库', 'A1-3', '2026-11-11 08:00')
  ]),
  pickingOrder('JJ20261111002', 'JC20261028002', '架大修二车间', '机械二班', '李四', '2026-11-11 10:00', '2026-11-11 08:10', [
    pickingDetail('JC20261028002', 1, 'GW0040004', 'GJ-004', '液压钳', '件', 'PC003', '中心工具库', 'B1-1', '2026-11-11 08:10'),
    pickingDetail('JC20261028002', 2, 'GW0040005', 'GJ-005', '剥线钳', '件', 'PC003', '中心工具库', 'B1-2', '2026-11-11 08:10'),
    pickingDetail('JC20261028002', 3, 'E280 0006', 'GJ-006', '数字钳形表', '件', 'PC004', '电气工具库', 'C1-1', '2026-11-11 08:10')
  ]),
  pickingOrder('JJ20261111003', 'JC20261028003', '架大修一车间', '电气二班', '王五', '2026-11-12 10:30', '2026-11-11 08:20', [
    pickingDetail('JC20261028003', 1, 'E280 0007', 'GJ-007', '电钻', '件', 'PC005', '中心工具库', 'A2-1', '2026-11-11 08:20')
  ]),
  pickingOrder('JJ20261111004', 'JC20261028004', '架大修一车间', '机械一班', '赵六', '2026-11-12 09:00', '2026-11-11 08:30', [
    pickingDetail('JC20261028004', 1, 'E280 0008', 'GJ-008', '内六角扳手', '件', 'PC006', '中心工具库', 'A3-1', '2026-11-11 08:30'),
    pickingDetail('JC20261028004', 2, 'E280 0009', 'GJ-009', '棘轮扳手', '件', 'PC006', '中心工具库', 'A3-2', '2026-11-11 08:30')
  ]),
  pickingOrder('JJ20261111005', 'JC20261028005', '架大修二车间', '电气二班', '孙七', '2026-11-12 14:30', '2026-11-11 08:40', [
    pickingDetail('JC20261028005', 1, 'E280 0010', 'GJ-010', '绝缘手套', '副', 'PC007', '电气工具库', 'C2-1', '2026-11-11 08:40')
  ]),
  pickingOrder('JJ20261111006', 'JC20261028006', '架大修二车间', '机械三班', '周八', '2026-11-13 08:30', '2026-11-11 08:50', [
    pickingDetail('JC20261028006', 1, 'E280 0011', 'GJ-011', '扭力扳手', '件', 'PC008', '中心工具库', 'B2-1', '2026-11-11 08:50'),
    pickingDetail('JC20261028006', 2, 'E280 0012', 'GJ-012', '套筒组套', '套', 'PC008', '中心工具库', 'B2-2', '2026-11-11 08:50'),
    pickingDetail('JC20261028006', 3, 'E280 0013', 'GJ-013', '十字螺丝刀', '把', 'PC009', '中心工具库', 'B2-3', '2026-11-11 08:50')
  ]),
  pickingOrder('JJ20261111007', 'JC20261028007', '架大修一车间', '电气三班', '吴九', '2026-11-13 15:00', '2026-11-11 09:00', [
    pickingDetail('JC20261028007', 1, 'E280 0014', 'GJ-014', '高压验电器', '支', 'PC010', '电气工具库', 'C3-1', '2026-11-11 09:00'),
    pickingDetail('JC20261028007', 2, 'E280 0015', 'GJ-015', '绝缘靴', '双', 'PC010', '电气工具库', 'C3-2', '2026-11-11 09:00')
  ])
];

// 拣选确认时间按 Asia/Shanghai 输出 yyyy-MM-dd HH:mm，与前端拣选明细字段口径一致。
function pickingNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date()).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

// 拣选状态为进程内内存态，重启服务后恢复初始未拣选；与前端 MockPickingRepository 行为一致。
const pickingState = PICKING_ORDERS.map((order) => ({
  ...order,
  details: order.details.map((detail) => ({ ...detail }))
}));

// 输出单据时附带 EPC 对应关系与进度数量；前端模型会自行计算数量，重复字段不影响解析。
function clonePickingOrder(order) {
  if (!order) return null;
  const details = order.details.map((detail) => ({
    ...detail,
    epc: PICKING_EPC_BY_RFID[detail.rfid] || ''
  }));
  const pickedCount = details.filter((detail) => detail.status === 'PICKED').length;
  return {
    ...order,
    details,
    totalCount: details.length,
    pickedCount,
    pendingCount: details.length - pickedCount
  };
}

function pickingOrders() {
  return pickingState.map(clonePickingOrder);
}

function pickingOrderByNo(orderNo) {
  return clonePickingOrder(pickingState.find((order) => order.orderNo === orderNo));
}

function pickingScanOrder() {
  return clonePickingOrder(pickingState[0]);
}

function pickingRfidByEpc(epc) {
  return PICKING_RFID_BINDINGS[epc] || null;
}

// 由明细状态汇总单据状态；空单据按未拣选处理，与前端 toPickingStatus 一致。
function pickingStatusFromDetails(details) {
  if (!details.length) return 'UNPICKED';
  if (details.every((detail) => detail.status === 'PICKED')) return 'PICKED';
  if (details.some((detail) => detail.status === 'PICKED')) return 'PARTIALLY_PICKED';
  return 'UNPICKED';
}

function pickingConfirm(orderNo, rfids) {
  const order = pickingState.find((item) => item.orderNo === orderNo);
  if (!order) return null;
  if (order.status === 'CLOSED') return { closed: true, order: clonePickingOrder(order) };

  const wanted = new Set(rfids);
  const now = pickingNow();
  order.details = order.details.map((detail) => {
    if (wanted.has(detail.rfid) && detail.status === 'UNPICKED') {
      return { ...detail, status: 'PICKED', updatedAt: now, updatedBy: '材料员' };
    }
    return detail;
  });
  order.status = pickingStatusFromDetails(order.details);
  order.updatedAt = now;
  order.updatedBy = '材料员';
  return { closed: false, order: clonePickingOrder(order) };
}

// 关闭单据：仅未拣选/部分拣选可关闭，保留已拣记录；已关闭幂等返回，已拣选完成禁止关闭。
function pickingClose(orderNo) {
  const order = pickingState.find((item) => item.orderNo === orderNo);
  if (!order) return null;
  if (order.status === 'CLOSED') return { alreadyClosed: true, order: clonePickingOrder(order) };
  if (order.status === 'PICKED') return { fullyPicked: true, order: clonePickingOrder(order) };
  const now = pickingNow();
  order.status = 'CLOSED';
  order.closedAt = now;
  order.updatedAt = now;
  order.updatedBy = '材料员';
  return { alreadyClosed: false, fullyPicked: false, order: clonePickingOrder(order) };
}

// 工班候选：从全部单据去重并按名称排序，避免前端分页后工班选项不完整。
function pickingWorkGroups(keyword) {
  const needle = keyword ? keyword.trim().toLowerCase() : '';
  return [...new Set(pickingState.map((order) => order.workGroup).filter(Boolean))]
    .sort()
    .map((name) => ({ code: name, name }))
    .filter((item) => !needle || item.name.toLowerCase().includes(needle));
}

const copy = (rows) => rows.map((row) => ({ ...row }));

module.exports = {
  WAREHOUSE_NAME,
  GATE_POINT,
  RFIDS: TOOLS.map((tool) => tool.rfidCode),
  stockDetails: () => copy(TOOLS),
  updateQuality,
  borrowFlows: () => copy(BORROW_ROWS),
  gateFlows: () => copy(GATE_ROWS),
  alarms: () => copy(ALARM_ROWS),
  rfidTraces: () => copy(TRACE_ROWS),
  users: () => copy(USER_ROWS),
  organizations: () => copy(ORG_ROWS),
  workOrderLines: () => copy(WORK_ORDER_LINES),
  materials: () => copy(MATERIAL_ROWS),
  transferLines: () => copy(TRANSFER_LINES),
  putawayOrders: () => copy(PUTAWAY_ORDERS),
  putawayLines,
  putawayConfirm,
  pickingOrders,
  pickingOrderByNo,
  pickingScanOrder,
  pickingRfidByEpc,
  pickingConfirm,
  pickingClose,
  pickingWorkGroups
};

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

function putawayLines(orderNo) {
  const order = PUTAWAY_ORDERS.find((item) => item.orderNo === orderNo);
  if (!order) return [];
  return Array.from({ length: order.totalCount }, (_, index) => {
    const tool = TOOLS[index % TOOLS.length];
    return {
      orderNo,
      inboundLineNo: String(index + 1),
      lineNo: String(index + 1),
      status: index < order.completedCount ? '在库' : '待上架',
      batchNo: 'PC20261209001',
      rfid: tool.rfidCode,
      itemCode: tool.materialCode,
      description: tool.materialDesc,
      unit: tool.unit,
      warehouse: WAREHOUSE_NAME
    };
  });
}

const copy = (rows) => rows.map((row) => ({ ...row }));

module.exports = {
  WAREHOUSE_NAME,
  GATE_POINT,
  RFIDS: TOOLS.map((tool) => tool.rfidCode),
  stockDetails: () => copy(TOOLS),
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
  putawayLines
};

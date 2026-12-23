const express = require('express');
const { pool } = require('../../db');
const { err, AppError } = require('../../errors');
const { sendSuccess } = require('../../response');
const { str, nullable, formatDate, overdueDays } = require('../../utils');
const vendorMock = require('../../mock/toolLibrary');
const {
  DOC_TO_DB_STATUS,
  DB_TO_DOC_STATUS,
  STOCK_SQL,
  ALARM_SQL,
  ALARM_TYPES,
  BIZ_TYPES,
  GATE_RESULTS,
  TRACE_EVENTS,
  HANDLE_STATUS_CONDITIONS,
  PUTAWAY_STATUSES,
  PUTAWAY_ORDER_SQL,
  PUTAWAY_LINE_SQL,
  optionalString,
  parsePageNo,
  parsePageSize,
  parseTime,
  formatDateTime,
  formatCheckCycle,
  formatNextCheckDate,
  materialDescription,
  openStockDetail,
  mapAlarmHandleStatus,
  openAlarmDetail,
  escapeLike,
  openPutawayOrderRow,
  openPutawayLineStatus,
  openPutawayLineRow,
  vendorValidation,
  vendorBody,
  vendorArray,
  vendorString,
  vendorMaterialCode,
  vendorQty,
  timeRange,
  timeMatch,
  pageResult,
} = require('./common');

const router = express.Router();
const alarmInboundRouter = express.Router();

router.post('/toolLib/workOrder/push', async (req, res) => {
  const body = vendorBody(req.body, '请求体');
  const workOrderNo = vendorString(body.workOrderNo, 'workOrderNo', 64);
  const workshopName = vendorString(body.workshopName, 'workshopName', 128);
  const consumeNo = vendorString(body.consumeNo, 'consumeNo', 64);
  const teamName = vendorString(body.teamName, 'teamName', 128, false);
  const applicant = vendorString(body.applicant, 'applicant', 64, false);
  const planDate = vendorString(body.planDate, 'planDate', 10, false);
  const inputLines = vendorArray(body.lines, 'lines');

  const lines = inputLines && inputLines.length
    ? inputLines.map((item, index) => {
      const line = vendorBody(item, `lines[${index}]`);
      return {
        lineNo: vendorString(line.lineNo, `lines[${index}].lineNo`, 32),
        materialCode: vendorMaterialCode(line.materialCode, `lines[${index}].materialCode`),
        toolName: vendorString(line.toolName, `lines[${index}].toolName`, 128),
        spec: vendorString(line.spec, `lines[${index}].spec`, 128, false),
        qty: vendorQty(line.qty, `lines[${index}].qty`),
        unit: vendorString(line.unit, `lines[${index}].unit`, 32)
      };
    })
    : vendorMock.workOrderLines();

  return sendSuccess(res, {
    workOrderNo,
    workshopName,
    teamName,
    applicant,
    planDate,
    consumeNo,
    lines,
    accepted: lines.length
  }, 'success');
});

router.post('/toolLib/user/sync', async (req, res) => {
  const input = vendorArray(req.body, '请求体');
  const rows = input && input.length
    ? input.map((item, index) => {
      const user = vendorBody(item, `[${index}]`);
      return {
        userName: vendorString(user.userName, `[${index}].userName`, 64),
        userAccount: vendorString(user.userAccount, `[${index}].userAccount`, 64),
        jobNo: vendorString(user.jobNo, `[${index}].jobNo`, 64),
        phone: vendorString(user.phone, `[${index}].phone`, 32, false),
        orgName: vendorString(user.orgName, `[${index}].orgName`, 128),
        position: vendorString(user.position, `[${index}].position`, 64, false),
        parentOrgName: vendorString(user.parentOrgName, `[${index}].parentOrgName`, 128, false),
        status: vendorString(user.status, `[${index}].status`, 16),
        role: vendorString(user.role, `[${index}].role`, 16, false)
      };
    })
    : vendorMock.users();

  return sendSuccess(res, { accepted: rows.length, rows }, 'success');
});

router.post('/toolLib/org/sync', async (req, res) => {
  const input = vendorArray(req.body, '请求体');
  const rows = input && input.length
    ? input.map((item, index) => {
      const org = vendorBody(item, `[${index}]`);
      return {
        orgCode: vendorString(org.orgCode, `[${index}].orgCode`, 64),
        orgName: vendorString(org.orgName, `[${index}].orgName`, 128),
        parentOrgCode: vendorString(org.parentOrgCode, `[${index}].parentOrgCode`, 64, false),
        parentOrgName: vendorString(org.parentOrgName, `[${index}].parentOrgName`, 128, false)
      };
    })
    : vendorMock.organizations();

  return sendSuccess(res, { accepted: rows.length, rows }, 'success');
});

router.post('/toolLib/material/sync', async (req, res) => {
  const input = vendorArray(req.body, '请求体');
  const rows = input && input.length
    ? input.map((item, index) => {
      const material = vendorBody(item, `[${index}]`);
      return {
        materialCode: vendorMaterialCode(material.materialCode, `[${index}].materialCode`),
        materialDesc: vendorString(material.materialDesc, `[${index}].materialDesc`, 256),
        unit: vendorString(material.unit, `[${index}].unit`, 32),
        largeCategory: vendorString(material.largeCategory, `[${index}].largeCategory`, 64, false),
        category: vendorString(material.category, `[${index}].category`, 64, false),
        categoryDesc: vendorString(material.categoryDesc, `[${index}].categoryDesc`, 128, false)
      };
    })
    : vendorMock.materials();

  return sendSuccess(res, { accepted: rows.length, rows }, 'success');
});

router.post('/toolLib/transfer/push', async (req, res) => {
  const body = vendorBody(req.body, '请求体');
  const transferNo = vendorString(body.transferNo, 'transferNo', 64);
  const toWarehouseName = vendorString(body.toWarehouseName, 'toWarehouseName', 128);
  const fromWarehouseId = vendorString(body.fromWarehouseId, 'fromWarehouseId', 64, false);
  const fromWarehouseName = vendorString(body.fromWarehouseName, 'fromWarehouseName', 128, false);
  const toWarehouseId = vendorString(body.toWarehouseId, 'toWarehouseId', 64, false);
  const transferDate = vendorString(body.transferDate, 'transferDate', 10, false);
  const operator = vendorString(body.operator, 'operator', 64, false);
  const inputLines = vendorArray(body.lines, 'lines');

  const lines = inputLines && inputLines.length
    ? inputLines.map((item, index) => {
      const line = vendorBody(item, `lines[${index}]`);
      return {
        lineNo: vendorString(line.lineNo, `lines[${index}].lineNo`, 32),
        materialCode: vendorMaterialCode(line.materialCode, `lines[${index}].materialCode`),
        materialDesc: vendorString(line.materialDesc, `lines[${index}].materialDesc`, 256, false),
        qty: vendorQty(line.qty, `lines[${index}].qty`),
        unit: vendorString(line.unit, `lines[${index}].unit`, 32)
      };
    })
    : vendorMock.transferLines();

  return sendSuccess(res, {
    transferNo,
    fromWarehouseId,
    fromWarehouseName,
    toWarehouseId,
    toWarehouseName,
    transferDate,
    operator,
    lines,
    accepted: lines.length
  }, 'success');
});

router.post('/toolLib/stock/query', async (req, res) => {
  const body = vendorBody(req.body, '请求体');
  const pageNo = parsePageNo(body.pageNo);
  const pageSize = parsePageSize(body.pageSize);
  const paging = { page: pageNo, pageSize, offset: (pageNo - 1) * pageSize };

  const rfidCode = optionalString(body.rfidCode, 'rfidCode', 128);
  const materialCode = optionalString(body.materialCode, 'materialCode', 64);
  const warehouseName = optionalString(body.warehouseName, 'warehouseName', 128);
  const stockStatus = optionalString(body.stockStatus, 'stockStatus', 32);

  if (stockStatus && !DOC_TO_DB_STATUS[stockStatus]) {
    throw vendorValidation('stockStatus 取值不合法');
  }

  const conditions = ['i.deleted_at IS NULL'];
  const params = [];

  if (rfidCode) {
    conditions.push('i.rfid = ?');
    params.push(rfidCode.toUpperCase());
  }
  if (materialCode) {
    conditions.push('i.material_code = ?');
    params.push(materialCode);
  }
  if (warehouseName) {
    conditions.push('w.name = ?');
    params.push(warehouseName);
  }
  if (stockStatus) {
    conditions.push(`i.inventory_status IN (${DOC_TO_DB_STATUS[stockStatus].map(() => '?').join(',')})`);
    params.push(...DOC_TO_DB_STATUS[stockStatus]);
  }

  const sql = `${STOCK_SQL} WHERE ${conditions.join(' AND ')} ORDER BY i.updated_at DESC, i.rfid`;
  const [dbRows] = await pool.query(sql, params);
  const byRfid = new Map(dbRows.map((row) => [nullable(row.rfid), openStockDetail(row)]));
  for (const row of vendorMock.stockDetails()) {
    if (!byRfid.has(row.rfidCode)) byRfid.set(row.rfidCode, row);
  }

  const rows = [...byRfid.values()].filter((row) => {
    if (rfidCode && row.rfidCode !== rfidCode.toUpperCase()) return false;
    if (materialCode && row.materialCode !== materialCode) return false;
    if (warehouseName && row.warehouseName !== warehouseName) return false;
    if (stockStatus && row.stockStatus !== stockStatus) return false;
    return true;
  });
  rows.sort((a, b) =>
    (b.lastUpdateTime || '').localeCompare(a.lastUpdateTime || '') ||
    (a.rfidCode || '').localeCompare(b.rfidCode || '')
  );

  return sendSuccess(res, {
    pageNo,
    pageSize,
    total: rows.length,
    rows: rows.slice(paging.offset, paging.offset + pageSize)
  }, 'success');
});

router.post('/toolLib/borrowFlow/query', async (req, res) => {
  const body = vendorBody(req.body, '请求体');
  const workOrderNo = optionalString(body.workOrderNo, 'workOrderNo', 64);
  const materialCode = optionalString(body.materialCode, 'materialCode', 64);
  const rfidCode = optionalString(body.rfidCode, 'rfidCode', 128);
  const bizType = optionalString(body.bizType, 'bizType', 16);
  const range = timeRange(body);
  if (bizType && !BIZ_TYPES.includes(bizType)) throw vendorValidation('bizType 取值不合法');

  const rows = vendorMock.borrowFlows().filter((row) => {
    if (workOrderNo && row.workOrderNo !== workOrderNo) return false;
    if (materialCode && row.materialCode !== materialCode) return false;
    if (rfidCode && row.rfidCode !== rfidCode.toUpperCase()) return false;
    if (bizType && row.bizType !== bizType) return false;
    return timeMatch(row.eventTime, range.beginTime, range.endTime);
  });
  return pageResult(res, rows, body);
});

router.post('/toolLib/gateFlow/query', async (req, res) => {
  const body = vendorBody(req.body, '请求体');
  const gatePoint = optionalString(body.gatePoint, 'gatePoint', 128);
  const rfidCode = optionalString(body.rfidCode, 'rfidCode', 128);
  const checkResult = optionalString(body.checkResult, 'checkResult', 16);
  const range = timeRange(body);
  if (checkResult && !GATE_RESULTS.includes(checkResult)) {
    throw vendorValidation('checkResult 取值不合法');
  }

  const rows = vendorMock.gateFlows().filter((row) => {
    if (gatePoint && row.gatePoint !== gatePoint) return false;
    if (rfidCode && row.rfidCode !== rfidCode.toUpperCase()) return false;
    if (checkResult && row.checkResult !== checkResult) return false;
    return timeMatch(row.passTime, range.beginTime, range.endTime);
  });
  return pageResult(res, rows, body);
});

router.post('/toolLib/alarm/query', async (req, res) => {
  const body = vendorBody(req.body, '请求体');
  const pageNo = parsePageNo(body.pageNo);
  const pageSize = parsePageSize(body.pageSize);
  const paging = { page: pageNo, pageSize, offset: (pageNo - 1) * pageSize };

  const alarmType = optionalString(body.alarmType, 'alarmType', 64);
  const handleStatus = optionalString(body.handleStatus, 'handleStatus', 32);
  const range = timeRange(body);
  if (alarmType && !ALARM_TYPES.includes(alarmType)) throw vendorValidation('alarmType 取值不合法');
  if (handleStatus && !HANDLE_STATUS_CONDITIONS[handleStatus]) {
    throw vendorValidation('handleStatus 取值不合法');
  }

  const conditions = [];
  const params = [];
  if (alarmType) {
    conditions.push('a.alert_type = ?');
    params.push(alarmType);
  }
  if (handleStatus) {
    conditions.push(HANDLE_STATUS_CONDITIONS[handleStatus]);
  }
  if (range.beginDate) {
    conditions.push('a.created_at >= ?');
    params.push(range.beginDate);
  }
  if (range.endDate) {
    conditions.push('a.created_at <= ?');
    params.push(range.endDate);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : 'WHERE 1 = 1';
  const sql = ALARM_SQL.replace('WHERE 1 = 1', where);
  const [dbRows] = await pool.query(sql, params);
  const byAlarmId = new Map(dbRows.map((row) => [nullable(row.alert_id), openAlarmDetail(row)]));
  for (const row of vendorMock.alarms()) {
    if (!byAlarmId.has(row.alarmId)) byAlarmId.set(row.alarmId, row);
  }

  const rows = [...byAlarmId.values()].filter((row) => {
    if (alarmType && row.alarmType !== alarmType) return false;
    if (handleStatus && row.handleStatus !== handleStatus) return false;
    return timeMatch(row.happenTime, range.beginTime, range.endTime);
  });
  rows.sort((a, b) =>
    (b.happenTime || '').localeCompare(a.happenTime || '') ||
    (a.alarmId || '').localeCompare(b.alarmId || '')
  );

  return sendSuccess(res, {
    pageNo,
    pageSize,
    total: rows.length,
    rows: rows.slice(paging.offset, paging.offset + pageSize)
  }, 'success');
});

router.post('/toolLib/rfidTrace/query', async (req, res) => {
  const body = vendorBody(req.body, '请求体');
  const rfidCode = optionalString(body.rfidCode, 'rfidCode', 128);
  const workOrderNo = optionalString(body.workOrderNo, 'workOrderNo', 64);
  const eventType = optionalString(body.eventType, 'eventType', 32);
  const range = timeRange(body);
  if (eventType && !TRACE_EVENTS.includes(eventType)) {
    throw vendorValidation('eventType 取值不合法');
  }

  const rows = vendorMock.rfidTraces().filter((row) => {
    if (rfidCode && row.rfidCode !== rfidCode.toUpperCase()) return false;
    if (workOrderNo && row.workOrderNo !== workOrderNo) return false;
    if (eventType && row.eventType !== eventType) return false;
    return timeMatch(row.eventTime, range.beginTime, range.endTime);
  });
  return pageResult(res, rows, body);
});

const receivedAlarms = new Map();

alarmInboundRouter.post('/', async (req, res) => {
  const list = vendorArray(req.body, '请求体', true);
  const alarmIds = [];
  list.forEach((item, index) => {
    const alarm = vendorBody(item, `[${index}]`);
    const alarmId = vendorString(alarm.alarmId, `[${index}].alarmId`, 64);
    const alarmType = vendorString(alarm.alarmType, `[${index}].alarmType`, 32);
    if (!ALARM_TYPES.includes(alarmType)) throw vendorValidation('alarmType 取值不合法');
    vendorString(alarm.rfidCode, `[${index}].rfidCode`, 128);
    vendorString(alarm.happenTime, `[${index}].happenTime`, 19);
    vendorString(alarm.materialCode, `[${index}].materialCode`, 64, false);
    if (!receivedAlarms.has(alarmId)) receivedAlarms.set(alarmId, { ...alarm });
    alarmIds.push(alarmId);
  });
  return sendSuccess(res, { accepted: alarmIds.length, alarmIds }, 'success');
});

module.exports = router;
module.exports.alarmInboundRouter = alarmInboundRouter;

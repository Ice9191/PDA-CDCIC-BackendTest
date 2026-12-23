const express = require('express');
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

// 拣选接口：字段、状态码与时间格式对齐前端 feature/picking 的 Model.kt。
// 前端仓库四个方法对应四个 endpoint：loadOrders / loadScanOrder / findRfidByEpc / submitPicking。

// loadOrders：返回待处理拣选单及明细，支持关键字、状态、工班和计划日期筛选。
router.post('/picking/order/query', async (req, res) => {
  const body = req.body || {};
  const pageNo = parsePageNo(body.pageNo);
  const pageSize = parsePageSize(body.pageSize);

  const keyword = optionalString(body.keyword, 'keyword', 128);
  const status = optionalString(body.status, 'status', 32);
  const workGroup = optionalString(body.workGroup, 'workGroup', 128);
  const beginDate = optionalString(body.beginDate, 'beginDate', 10);
  const endDate = optionalString(body.endDate, 'endDate', 10);
  if (status && !['UNPICKED', 'PARTIALLY_PICKED', 'PICKED', 'CLOSED'].includes(status)) {
    throw vendorValidation('status 取值不合法');
  }

  const needle = keyword ? keyword.toLowerCase() : null;
  const rows = vendorMock.pickingOrders().filter((order) => {
    if (status && order.status !== status) return false;
    if (workGroup && order.workGroup !== workGroup) return false;
    if (beginDate && order.plannedDate.slice(0, 10) < beginDate) return false;
    if (endDate && order.plannedDate.slice(0, 10) > endDate) return false;
    if (needle && ![order.orderNo, order.borrowOrderNo, order.borrower, order.workshop, order.workGroup]
      .some((value) => str(value).toLowerCase().includes(needle))) return false;
    return true;
  });
  rows.sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || a.orderNo.localeCompare(b.orderNo));
  const offset = (pageNo - 1) * pageSize;

  return sendSuccess(res, {
    pageNo,
    pageSize,
    total: rows.length,
    rows: rows.slice(offset, offset + pageSize)
  }, 'success');
});

// loadScanOrder：返回拣选作业页单据及明细；传入 orderNo 时取指定单据，否则取默认单据。
router.post('/picking/order/detail/query', async (req, res) => {
  const body = req.body || {};
  const orderNo = optionalString(body.orderNo, 'orderNo', 64);
  const order = orderNo ? vendorMock.pickingOrderByNo(orderNo) : vendorMock.pickingScanOrder();
  if (!order) throw err.notFound('未找到拣选单');
  return sendSuccess(res, order, 'success');
});

// findRfidByEpc：查询原始 EPC 绑定的业务 RFID 编码，未绑定返回 null。
router.post('/picking/rfid/query', async (req, res) => {
  const body = req.body || {};
  const epc = vendorString(body.epc, 'epc', 128);
  return sendSuccess(res, vendorMock.pickingRfidByEpc(epc), 'success');
});

// submitPicking：提交本批次拣选，返回更新后的单据；rfid 不属于本单或单据已关闭均拒绝。
router.post('/picking/confirm', async (req, res) => {
  const body = req.body || {};
  const orderNo = vendorString(body.orderNo, 'orderNo', 64);
  const rfids = vendorArray(body.rfids, 'rfids', true).map((value, index) =>
    vendorString(value, `rfids[${index}]`, 128));
  if (new Set(rfids).size !== rfids.length) throw vendorValidation('rfids 不能重复');

  const order = vendorMock.pickingOrderByNo(orderNo);
  if (!order) throw err.notFound('未找到拣选单');
  const knownRfids = new Set(order.details.map((detail) => detail.rfid));
  for (const rfid of rfids) {
    if (!knownRfids.has(rfid)) throw new AppError(404, 'RFID_NOT_IN_ORDER', `RFID ${rfid} 不属于当前拣选单`);
  }

  const result = vendorMock.pickingConfirm(orderNo, rfids);
  if (!result) throw err.notFound('未找到拣选单');
  if (result.closed) {
    throw new AppError(409, 'ORDER_CLOSED', '拣选单已关闭，不能继续拣选');
  }
  return sendSuccess(res, result.order, 'success');
});

// closePickingOrder：手动关闭未拣选/部分拣选单据，保留已拣记录；已关闭幂等返回。
router.post('/picking/order/close', async (req, res) => {
  const body = req.body || {};
  const orderNo = vendorString(body.orderNo, 'orderNo', 64);
  const result = vendorMock.pickingClose(orderNo);
  if (!result) throw err.notFound('未找到拣选单');
  if (result.fullyPicked) {
    throw new AppError(409, 'STATE_CONFLICT', '已全部拣选的单据不能关闭');
  }
  return sendSuccess(res, result.order, 'success');
});

// workGroupQuery：工班候选列表，供筛选抽屉搜索选择；keyword 可选。
router.post('/picking/work-group/query', async (req, res) => {
  const body = req.body || {};
  const pageNo = parsePageNo(body.pageNo);
  const pageSize = parsePageSize(body.pageSize);
  const keyword = optionalString(body.keyword, 'keyword', 128);
  const all = vendorMock.pickingWorkGroups(keyword);
  const offset = (pageNo - 1) * pageSize;
  return sendSuccess(res, {
    pageNo,
    pageSize,
    total: all.length,
    rows: all.slice(offset, offset + pageSize)
  }, 'success');
});

module.exports = router;

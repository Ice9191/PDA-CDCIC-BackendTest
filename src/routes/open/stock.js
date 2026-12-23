const express = require('express');
const { pool, withTransaction } = require('../../db');
const { err } = require('../../errors');
const { sendSuccess } = require('../../response');
const { authenticate, requirePermission } = require('../../auth');
const { requiredString } = require('../../utils');
const { logAction, queryOne } = require('../../services/shared');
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

router.post(
  '/toolLib/stock/updateQuality',
  authenticate,
  requirePermission('inventory.write'),
  async (req, res) => {
    const body = req.body || {};
    const rfidCode = requiredString(body.rfidCode, 'rfidCode', 128);
    const qualityStatus = requiredString(body.qualityStatus, 'qualityStatus', 16);
    if (!['好件', '坏件'].includes(qualityStatus)) {
      throw err.validation('qualityStatus 只能是好件或坏件');
    }

    const [existing] = await pool.query(
      'SELECT rfid FROM inventory WHERE rfid = ? AND deleted_at IS NULL',
      [rfidCode]
    );
    let data;
    if (existing.length) {
      data = await withTransaction(async (connection) => {
        const row = await queryOne(
          connection,
          `${STOCK_SQL} WHERE i.rfid = ? AND i.deleted_at IS NULL FOR UPDATE`,
          [rfidCode]
        );
        if (!row) throw err.notFound('未找到对应的库存记录');
        if (row.tool_condition === qualityStatus) return openStockDetail(row);

        await connection.query(
          'UPDATE inventory SET tool_condition = ?, updated_at = UTC_TIMESTAMP(3) WHERE rfid = ?',
          [qualityStatus, rfidCode]
        );
        await logAction(connection, req.auth, 'inventory', 'CHANGE_CONDITION', {
          rfid: rfidCode,
          before: { condition: row.tool_condition, inventoryStatus: row.inventory_status },
          after: { condition: qualityStatus, inventoryStatus: row.inventory_status }
        });
        const [freshRows] = await connection.query(
          `${STOCK_SQL} WHERE i.rfid = ? AND i.deleted_at IS NULL`,
          [rfidCode]
        );
        return openStockDetail(freshRows[0]);
      });
    } else {
      data = vendorMock.updateQuality(rfidCode, qualityStatus);
      if (!data) throw err.notFound('未找到对应的库存记录');
    }
    return sendSuccess(res, data, '变更成功');
  }
);

module.exports = router;

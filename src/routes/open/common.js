const { err, AppError } = require('../../errors');
const { sendSuccess } = require('../../response');
const { str, nullable, formatDate, overdueDays } = require('../../utils');

const DOC_TO_DB_STATUS = {
  '在库': ['在库', '待拣选', '已备货', '待上架'],
  '借出': ['已借出'],
  '送检': ['已送检'],
  '送修': ['已送修'],
  '报废': ['已报废'],
  '遗失': ['已遗失', '盘亏'],
  '退货': ['已退货']
};

const DB_TO_DOC_STATUS = Object.fromEntries(
  Object.entries(DOC_TO_DB_STATUS).flatMap(([docStatus, dbStatuses]) =>
    dbStatuses.map((dbStatus) => [dbStatus, docStatus])
  )
);

const STOCK_SQL = `
  SELECT i.rfid,
         i.material_code,
         m.description,
         m.specification,
         m.unit,
         m.category,
         i.inventory_status,
         i.tool_condition,
         i.fault_description,
         w.name AS warehouse_name,
         i.location_code,
         m.requires_inspection,
         m.inspection_cycle_months,
         i.next_inspection_date,
         i.updated_at
    FROM inventory i
    JOIN materials m ON m.code = i.material_code
    LEFT JOIN warehouses w ON w.code = i.warehouse_code
`;

const ALARM_SQL = `
  SELECT a.alert_id, a.alert_type, a.status, a.handling_status, a.created_at, a.closed_at,
         l.work_order_no, l.borrow_order_no, l.borrowed_at, l.due_at, l.rfid,
         borrower.name AS borrower_name,
         m.code AS material_code,
         m.description AS material_description,
         m.specification AS material_specification
    FROM overdue_alerts a
    JOIN loan_records l ON l.id = a.loan_id
    JOIN users borrower ON borrower.id = l.borrower_id
    JOIN inventory i ON i.rfid = l.rfid
    JOIN materials m ON m.code = i.material_code
   WHERE 1 = 1
   ORDER BY a.created_at DESC, a.alert_id`;

const ALARM_TYPES = ['超期未还', '门禁异常'];
const BIZ_TYPES = ['借出', '归还'];
const GATE_RESULTS = ['正常放行', '异常告警'];
const TRACE_EVENTS = ['进门', '出门', '借用', '拣选', '归还', '盘点', '送检', '送修', '报废', '遗失', '退货'];

const HANDLE_STATUS_CONDITIONS = {
  '待处理': "(a.handling_status = '待处理' OR a.status = '提醒中')",
  '处理中': "(a.handling_status = '处理中')",
  '已处理': "(a.handling_status = '已处理' AND a.closed_at IS NULL)",
  '已关闭': "(a.closed_at IS NOT NULL OR a.status = '已闭环' OR a.handling_status = '已关闭')"
};

const PUTAWAY_STATUSES = ['待上架', '部分上架', '已上架'];

const PUTAWAY_ORDER_SQL = `
  SELECT po.order_no,
         po.inbound_order_no,
         po.status,
         po.warehouse_code,
         w.name AS warehouse_name,
         COALESCE((SELECT u.name
                     FROM putaway_lines done
                     JOIN users u ON u.id = done.putaway_by
                    WHERE done.order_no = po.order_no
                      AND done.putaway_at IS NOT NULL
                    ORDER BY done.putaway_at DESC, done.line_no DESC
                    LIMIT 1), '') AS operator_name,
         (SELECT MAX(done.putaway_at)
            FROM putaway_lines done
           WHERE done.order_no = po.order_no) AS last_putaway_at,
         (SELECT COUNT(*)
            FROM putaway_lines l
           WHERE l.order_no = po.order_no) AS total_count,
         (SELECT COUNT(*)
            FROM putaway_lines l
           WHERE l.order_no = po.order_no AND l.actual_location IS NOT NULL) AS completed_count
    FROM putaway_orders po
    LEFT JOIN warehouses w ON w.code = po.warehouse_code
   WHERE 1 = 1
   ORDER BY CASE
              WHEN po.status IN ('待上架', '部分上架') THEN 0
              WHEN po.status = '已上架' THEN 2
              ELSE 1
            END,
            po.created_at DESC, po.order_no`;

const PUTAWAY_LINE_SQL = `
  SELECT pl.order_no,
         pl.inbound_line_no,
         pl.line_no,
         pl.rfid,
         pl.actual_location,
         pl.warehouse_code,
         w.name AS warehouse_name,
         i.inventory_status,
         i.batch_no,
         m.code AS item_code,
         m.description AS material_description,
         m.unit
    FROM putaway_lines pl
    JOIN inventory i ON i.rfid = pl.rfid
    JOIN materials m ON m.code = i.material_code
    LEFT JOIN warehouses w ON w.code = pl.warehouse_code
   WHERE pl.order_no = ?
   ORDER BY pl.line_no`;

function optionalString(value, field, maxLength) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw err.validation(`${field} 必须为字符串`);
  const result = value.trim();
  if (!result) return null;
  if (result.length > maxLength) {
    throw err.validation(`${field} 长度不能超过 ${maxLength}`);
  }
  return result;
}

function parsePageNo(value) {
  if (value === undefined || value === null || value === '') return 1;
  const pageNo = Number(value);
  if (!Number.isInteger(pageNo) || pageNo < 1) {
    throw err.validation('pageNo 必须从 1 开始');
  }
  return pageNo;
}

function parsePageSize(value) {
  if (value === undefined || value === null || value === '') return 20;
  const pageSize = Number(value);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
    throw err.validation('pageSize 必须在 1 到 200 之间');
  }
  return pageSize;
}

function parseTime(value, field) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    throw err.validation(`${field} 格式必须为 yyyy-MM-dd HH:mm:ss`);
  }
  const [datePart, timePart] = value.split(' ');
  const [year, month, day] = datePart.split('-').map(Number);
  const [hour, minute, second] = timePart.split(':').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw err.validation(`${field} 格式必须为 yyyy-MM-dd HH:mm:ss`);
  }
  const parsed = new Date(Date.UTC(year, month - 1, day, hour - 8, minute, second));
  if (Number.isNaN(parsed.getTime())) {
    throw err.validation(`${field} 格式必须为 yyyy-MM-dd HH:mm:ss`);
  }
  return parsed;
}

function formatDateTime(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function formatCheckCycle(value) {
  if (value === null || value === undefined) return null;
  const months = Number(value);
  return Number.isFinite(months) ? `${months} 个月` : null;
}

function formatNextCheckDate(value) {
  const date = formatDate(value);
  return date ? `${date} 00:00:00` : null;
}

function materialDescription(row) {
  const description = nullable(row.description);
  const specification = nullable(row.specification);
  if (description && specification) {
    return description.includes(specification) ? description : `${description} ${specification}`;
  }
  return description || specification;
}

function openStockDetail(row) {
  return {
    rfidCode: nullable(row.rfid),
    materialCode: nullable(row.material_code),
    materialDesc: materialDescription(row),
    unit: nullable(row.unit),
    category: nullable(row.category),
    stockStatus: DB_TO_DOC_STATUS[row.inventory_status] || nullable(row.inventory_status),
    qualityStatus: nullable(row.tool_condition),
    faultDesc: nullable(row.fault_description),
    warehouseName: nullable(row.warehouse_name),
    locator: nullable(row.location_code),
    needCheck: row.requires_inspection === null || row.requires_inspection === undefined
      ? null
      : Boolean(row.requires_inspection),
    checkCycle: formatCheckCycle(row.inspection_cycle_months),
    nextCheckDate: formatNextCheckDate(row.next_inspection_date),
    lastStocktakeTime: null,
    lastUpdateTime: formatDateTime(row.updated_at)
  };
}

function mapAlarmHandleStatus(row) {
  if (row.closed_at || row.status === '已闭环' || row.handling_status === '已关闭') return '已关闭';
  if (row.handling_status === '已处理') return '已处理';
  if (row.handling_status === '处理中' || row.status === '已催还') return '处理中';
  if (row.handling_status === '待处理' || row.status === '提醒中') return '待处理';
  return nullable(row.handling_status) || nullable(row.status);
}

function openAlarmDetail(row) {
  const days = overdueDays(row.due_at);
  const materialDesc = materialDescription({
    description: row.material_description,
    specification: row.material_specification
  });
  const rfidCode = nullable(row.rfid);
  const alarmType = nullable(row.alert_type);
  const alarmContent = alarmType === '门禁异常'
    ? `${materialDesc || ''}（${rfidCode || ''}）门禁异常告警`
    : `${materialDesc || ''}（${rfidCode || ''}）超期 ${days === null ? '未知' : days} 天仍未归还`;

  return {
    alarmId: nullable(row.alert_id),
    alarmType,
    workOrderNo: nullable(row.work_order_no),
    borrowNo: nullable(row.borrow_order_no),
    borrower: nullable(row.borrower_name),
    rfidCode,
    materialCode: nullable(row.material_code),
    materialDesc,
    borrowTime: formatDateTime(row.borrowed_at),
    shouldReturnTime: formatDateTime(row.due_at),
    overdueDays: days,
    handleStatus: mapAlarmHandleStatus(row),
    happenTime: formatDateTime(row.created_at) || formatDateTime(row.due_at),
    alarmContent
  };
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, '\\$&');
}

function openPutawayOrderRow(row) {
  return {
    inboundOrderNo: str(row.inbound_order_no),
    orderNo: str(row.order_no),
    status: str(row.status),
    operator: str(row.operator_name),
    putawayTime: row.last_putaway_at ? formatDateTime(row.last_putaway_at) : '',
    warehouse: str(row.warehouse_name || row.warehouse_code),
    completedCount: Number(row.completed_count || 0),
    totalCount: Number(row.total_count || 0)
  };
}

function openPutawayLineStatus(row) {
  if (row.actual_location || row.inventory_status === '在库') return '在库';
  return nullable(row.inventory_status) || '待上架';
}

function openPutawayLineRow(row) {
  return {
    orderNo: str(row.order_no),
    inboundLineNo: row.inbound_line_no === null || row.inbound_line_no === undefined
      ? ''
      : String(row.inbound_line_no),
    lineNo: String(row.line_no),
    status: openPutawayLineStatus(row),
    batchNo: str(row.batch_no),
    rfid: str(row.rfid),
    itemCode: str(row.item_code),
    description: str(row.material_description),
    unit: str(row.unit),
    warehouse: str(row.warehouse_name || row.warehouse_code)
  };
}

function vendorValidation(message) {
  return new AppError(400, 40001, message);
}

function vendorBody(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw vendorValidation(`${field} 必须为对象`);
  }
  return value;
}

function vendorArray(value, field, required = false) {
  if (value === undefined || value === null) {
    if (required) throw vendorValidation(`${field} 不能为空`);
    return null;
  }
  if (!Array.isArray(value)) throw vendorValidation(`${field} 必须为数组`);
  return value;
}

function vendorString(value, field, maxLength = 128, required = true) {
  if (value === undefined || value === null || value === '') {
    if (required) throw vendorValidation(`${field} 不能为空`);
    return null;
  }
  if (typeof value !== 'string') throw vendorValidation(`${field} 必须为字符串`);
  const result = value.trim();
  if (!result) {
    if (required) throw vendorValidation(`${field} 不能为空`);
    return null;
  }
  if (result.length > maxLength) throw vendorValidation(`${field} 长度不能超过 ${maxLength}`);
  return result;
}

function vendorMaterialCode(value, field) {
  // 仅 GW0040002~GW0040005 四条明细固定使用文档口径的 12 位物资编码；
  // 其余 mock 数据允许沿用原有自定义编码（如 GJ-001、300203）。
  return vendorString(value, field, 64);
}

function vendorQty(value, field) {
  const qty = Number(value);
  if (!Number.isFinite(qty) || qty <= 0) throw vendorValidation(`${field} 必须为正数`);
  return qty;
}

function timeRange(body) {
  const beginDate = parseTime(body.beginTime, 'beginTime');
  const endDate = parseTime(body.endTime, 'endTime');
  return {
    beginDate,
    endDate,
    beginTime: beginDate ? body.beginTime : null,
    endTime: endDate ? body.endTime : null
  };
}

function timeMatch(value, beginTime, endTime) {
  if (!value) return false;
  if (beginTime && value < beginTime) return false;
  if (endTime && value > endTime) return false;
  return true;
}

function pageResult(res, rows, body) {
  const pageNo = parsePageNo(body.pageNo);
  const pageSize = parsePageSize(body.pageSize);
  const offset = (pageNo - 1) * pageSize;
  return sendSuccess(res, {
    pageNo,
    pageSize,
    total: rows.length,
    rows: rows.slice(offset, offset + pageSize)
  }, 'success');
}

function formatTime(value) {
  return formatDateTime(value) || '';
}

function formatDay(value) {
  const time = formatDateTime(value);
  return time ? time.slice(0, 10) : '';
}

function openPageResult(res, rows, body) {
  const pageNo = parsePageNo(body.pageNo);
  const pageSize = parsePageSize(body.pageSize);
  const offset = (pageNo - 1) * pageSize;
  return sendSuccess(res, {
    pageNo,
    pageSize,
    total: rows.length,
    rows: rows.slice(offset, offset + pageSize)
  }, '成功');
}

module.exports = {
  formatTime,
  formatDay,
  openPageResult,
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
};

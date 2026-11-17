const { str, iso, nullable, formatDate, overdueDays } = require('./utils');

function pickingStatus(row) {
  if (row.status === 'CLOSED') return 'CLOSED';
  const total = Number(row.total_count || 0);
  const picked = Number(row.picked_count || 0);
  if (total === 0 || picked === 0) return 'UNPICKED';
  if (picked >= total) return 'PICKED';
  return 'PARTIALLY_PICKED';
}

function returnStatus(row) {
  const status = str(row.status);
  if (status === '已上架') return 'RETURNED';
  if (status === '部分上架') return 'PARTIALLY_RETURNED';
  return 'UNRETURNED';
}

function otherStatus(row) {
  if (row.closed_at) return 'CLOSED';
  const total = Number(row.total_count || 0);
  const completed = Number(row.completed_count || 0);
  if (total === 0 || completed === 0) return 'PENDING';
  if (completed >= total) return 'COMPLETED';
  return 'PARTIALLY';
}

function putawayDetail(row) {
  return {
    orderNo: str(row.order_no),
    inboundLineNo: row.inbound_line_no === null || row.inbound_line_no === undefined ? '' : String(row.inbound_line_no),
    lineNo: String(row.line_no),
    status: row.actual_location ? '已上架' : '待上架',
    batchNo: str(row.batch_no),
    rfid: str(row.rfid),
    itemCode: str(row.item_code),
    description: str(row.material_description || row.description),
    unit: str(row.unit),
    warehouse: str(row.warehouse_code),
    location: str(row.actual_location || row.recommended_location),
    inventoryStatus: str(row.inventory_status)
  };
}

function putawayOrder(row, details = []) {
  return {
    inboundOrderNo: str(row.inbound_order_no),
    orderNo: str(row.order_no),
    status: str(row.status),
    operator: str(row.operator_name),
    putawayTime: iso(row.last_putaway_at),
    details: details.map(putawayDetail)
  };
}

function pickingTool(row, orderStatus) {
  const completed = Boolean(row.picked_at);
  let canProcess = true;
  let blockedReason = '';
  if (orderStatus === 'CLOSED') {
    canProcess = false;
    blockedReason = '拣选单已关闭';
  } else if (completed) {
    canProcess = false;
    blockedReason = '本件已完成拣选';
  } else if (str(row.tool_condition) !== '好件') {
    canProcess = false;
    blockedReason = '坏件不能执行普通拣选';
  } else if (str(row.inventory_status) !== '待拣选') {
    canProcess = false;
    blockedReason = '库存状态不允许拣选';
  } else if (!row.reservation_ok) {
    canProcess = false;
    blockedReason = '本件已被其他单据占用';
  }
  return {
    id: Number(row.line_no),
    name: str(row.material_description || row.description),
    itemCode: str(row.item_code),
    rfid: str(row.rfid),
    location: str(row.recommended_location),
    unit: str(row.unit),
    warehouse: str(row.warehouse_code),
    condition: str(row.tool_condition),
    completed,
    completedAt: iso(row.picked_at),
    canProcess,
    blockedReason
  };
}

function pickingOrder(row) {
  return {
    orderNo: str(row.order_no),
    status: pickingStatus(row),
    workshop: str(row.workshop),
    borrower: str(row.borrower_name),
    pendingCount: Math.max(0, Number(row.total_count || 0) - Number(row.picked_count || 0)),
    plannedDate: iso(row.planned_at),
    totalCount: Number(row.total_count || 0),
    pickedCount: Number(row.picked_count || 0),
    workOrderNo: str(row.work_order_no),
    createdBy: str(row.created_by_name),
    createdAt: iso(row.created_at),
    borrowOrderNo: str(row.borrow_order_no),
    team: str(row.team)
  };
}

function pickingOrderDetail(orderRow, toolRows) {
  const status = pickingStatus(orderRow);
  return {
    order: pickingOrder(orderRow),
    tools: toolRows.map((row) => pickingTool(row, status))
  };
}

function returnTool(row, orderStatus) {
  const completed = Boolean(row.actual_location);
  let canProcess = true;
  let blockedReason = '';
  if (orderStatus === 'RETURNED') {
    canProcess = false;
    blockedReason = '本上架单已完成';
  } else if (completed) {
    canProcess = false;
    blockedReason = '本件已完成上架';
  } else if (str(row.tool_condition) !== '好件') {
    canProcess = false;
    blockedReason = '坏件不能通过普通归还上架';
  } else if (str(row.inventory_status) !== '待上架') {
    canProcess = false;
    blockedReason = '库存状态不允许普通上架';
  } else if (row.requires_inspection && row.next_inspection_date) {
    canProcess = false;
    blockedReason = '已安排送检，不能通过普通归还上架';
  }
  return {
    id: Number(row.line_no),
    name: str(row.material_description),
    itemCode: str(row.item_code),
    rfid: str(row.rfid),
    location: str(row.recommended_location),
    unit: str(row.unit),
    warehouse: str(row.warehouse_code),
    condition: str(row.tool_condition),
    completed,
    completedAt: iso(row.putaway_at),
    canProcess,
    blockedReason
  };
}

function returnOrder(row) {
  const status = returnStatus(row);
  return {
    orderNo: str(row.order_no),
    status,
    workshop: str(row.workshop),
    returner: str(row.returner_name),
    pendingCount: Math.max(0, Number(row.total_count || 0) - Number(row.completed_count || 0)),
    returnedDate: iso(row.returned_at),
    totalCount: Number(row.total_count || 0),
    returnedCount: Number(row.completed_count || 0),
    workOrderNo: str(row.work_order_no),
    createdBy: str(row.created_by_name),
    createdAt: iso(row.created_at),
    returnOrderNo: str(row.return_order_no),
    team: str(row.team)
  };
}

function returnOrderDetail(orderRow, toolRows) {
  const status = returnStatus(orderRow);
  return {
    order: returnOrder(orderRow),
    tools: toolRows.map((row) => returnTool(row, status))
  };
}

function tempTool(row) {
  return {
    rfid: str(row.rfid),
    itemCode: str(row.item_code),
    name: str(row.material_description || row.description),
    unit: str(row.unit),
    location: str(row.location_code)
  };
}

function tempBorrowLine(row) {
  return {
    lineNo: Number(row.line_no),
    tool: tempTool(row),
    borrowed: Boolean(row.borrowed_at),
    borrowedAt: iso(row.borrowed_at),
    picked: Boolean(row.picked_at)
  };
}

function tempBorrowOrder(row, lines = []) {
  const borrowedCount = lines.filter((line) => line.borrowed).length;
  return {
    orderNo: str(row.order_no),
    workOrderNo: str(row.work_order_no),
    borrower: str(row.borrower_name),
    workshop: str(row.workshop),
    team: str(row.team),
    remark: str(row.remark),
    createdBy: str(row.created_by_name),
    createdAt: iso(row.created_at),
    status: borrowedCount === lines.length && lines.length > 0 ? '已借出' : '草稿',
    lines
  };
}

function tempBorrowOrderDetail(orderRow, lineRows) {
  return tempBorrowOrder(orderRow, lineRows.map(tempBorrowLine));
}

function tempReturnLine(row) {
  return {
    lineNo: Number(row.line_no),
    tool: tempTool(row),
    borrowOrderNo: str(row.borrow_order_no),
    borrower: str(row.borrower_name),
    borrowedAt: iso(row.borrowed_at),
    returned: Boolean(row.returned_at),
    returnedAt: iso(row.returned_at),
    location: str(row.actual_location)
  };
}

function tempReturnOrder(row, lines = []) {
  return {
    orderNo: str(row.order_no),
    workOrderNo: str(row.work_order_no),
    returner: str(row.returner_name),
    location: str(row.default_location),
    remark: str(row.remark),
    createdBy: str(row.created_by_name),
    createdAt: iso(row.created_at),
    lines,
    returnerEmployeeNo: str(row.returner_employee_no)
  };
}

function tempReturnOrderDetail(orderRow, lineRows) {
  return tempReturnOrder(orderRow, lineRows.map(tempReturnLine));
}

function otherTool(row, task) {
  const completed = Boolean(row.completed_at);
  const sourceReady = Boolean(row.source_ready);
  let canProcess = true;
  let blockedReason = '';
  if (task.closed) {
    canProcess = false;
    blockedReason = '来源任务已关闭';
  } else if (!sourceReady) {
    canProcess = false;
    blockedReason = '来源单据尚未就绪';
  } else if (completed) {
    canProcess = false;
    blockedReason = '本件已完成处理';
  } else if (task.taskKind === 'PICKING' && str(row.inventory_status) !== '待拣选') {
    canProcess = false;
    blockedReason = '库存状态不允许拣选';
  } else if (task.taskKind === 'PUTAWAY' && str(row.inventory_status) !== '待上架') {
    canProcess = false;
    blockedReason = '库存状态不允许上架';
  } else if (task.taskKind === 'PUTAWAY' && str(row.tool_condition) !== '好件') {
    canProcess = false;
    blockedReason = '质量不允许的件不能普通上架';
  }
  return {
    rfid: str(row.rfid),
    name: str(row.material_description),
    location: str(task.taskKind === 'PUTAWAY' && row.actual_location ? row.actual_location : row.original_location),
    completed,
    warehouse: str(row.warehouse_code),
    canProcess,
    blockedReason
  };
}

function otherTask(row, toolRows) {
  const task = {
    sourceNo: str(row.source_no),
    sourceType: str(row.source_type),
    date: iso(row.source_date),
    closed: Boolean(row.closed_at),
    taskKind: str(row.task_kind)
  };
  return {
    sourceNo: task.sourceNo,
    sourceType: task.sourceType,
    date: task.date,
    tools: toolRows.map((toolRow) => otherTool(toolRow, task)),
    closed: task.closed
  };
}

function stockDetail(row) {
  return {
    rfid: str(row.rfid),
    itemCode: str(row.item_code),
    description: str(row.description),
    specification: nullable(row.specification),
    unit: str(row.unit),
    category: nullable(row.category),
    inventoryStatus: str(row.inventory_status),
    condition: str(row.tool_condition),
    faultDescription: nullable(row.fault_description),
    warehouse: str(row.warehouse_code),
    location: nullable(row.location_code),
    requiresInspection: row.requires_inspection === null || row.requires_inspection === undefined
      ? null
      : Boolean(row.requires_inspection),
    inspectionCycle: row.inspection_cycle_months === null || row.inspection_cycle_months === undefined
      ? null
      : `${Number(row.inspection_cycle_months)}个月`,
    nextInspectionDate: formatDate(row.next_inspection_date)
  };
}

function overdueAlert(row) {
  return {
    alertId: str(row.alert_id),
    alertType: str(row.alert_type),
    workOrderNo: str(row.work_order_no),
    borrowOrderNo: str(row.borrow_order_no),
    borrower: str(row.borrower_name),
    toolName: str(row.material_description),
    rfid: str(row.rfid),
    itemCode: str(row.item_code),
    borrowedAt: iso(row.borrowed_at),
    dueAt: iso(row.due_at),
    overdueDays: overdueDays(row.due_at),
    status: nullable(row.status),
    handlingStatus: nullable(row.handling_status)
  };
}

module.exports = {
  pickingStatus,
  returnStatus,
  otherStatus,
  putawayDetail,
  putawayOrder,
  pickingOrder,
  pickingOrderDetail,
  returnOrder,
  returnOrderDetail,
  tempBorrowOrderDetail,
  tempReturnOrderDetail,
  otherTask,
  stockDetail,
  overdueAlert
};

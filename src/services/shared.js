const { pool } = require('../db');
const { err } = require('../errors');
const { makeId, requiredString, str } = require('../utils');

async function paginate(connection, baseSql, params, paging) {
  const [[countRow]] = await connection.query(
    `SELECT COUNT(*) AS total FROM (${baseSql}) AS page_rows`,
    params
  );
  const [rows] = await connection.query(
    `${baseSql} LIMIT ? OFFSET ?`,
    [...params, paging.pageSize, paging.offset]
  );
  return { rows, total: Number(countRow.total || 0) };
}

function page(items, paging, total) {
  return { data: { items, page: paging.page, pageSize: paging.pageSize, total } };
}

async function findLocation(connection, code, warehouseCode) {
  const location = requiredString(code, 'location', 64);
  const [rows] = await connection.query(
    'SELECT warehouse_code, enabled FROM locations WHERE code = ?',
    [location]
  );
  const row = rows[0];
  if (!row || !row.enabled) {
    throw err.notFound('货位不存在或已停用');
  }
  if (row.warehouse_code !== warehouseCode) {
    throw err.conflict('LOCATION_NOT_IN_WAREHOUSE', '实际货位不属于本单据的目标仓库');
  }
  return location;
}

async function logAction(connection, auth, module, action, options = {}) {
  await connection.query(
    `INSERT INTO operation_logs
       (id, actor_id, module, action, order_no, line_no, rfid, before_data, after_data, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
    [
      makeId('LOG'),
      auth.userId,
      module,
      action,
      options.orderNo || null,
      options.lineNo === undefined ? null : Number(options.lineNo),
      options.rfid || null,
      options.before === undefined ? null : JSON.stringify(options.before),
      options.after === undefined ? null : JSON.stringify(options.after)
    ]
  );
}

function assertWarehouse(row, warehouseCode, message = '记录不属于当前授权仓库') {
  if (!row) throw err.notFound();
  if (row.warehouse_code !== warehouseCode) throw err.forbidden(message);
  return row;
}

async function queryOne(connection, sql, params = []) {
  const [rows] = await connection.query(sql, params);
  return rows[0] || null;
}

function uniqueStringList(value, field, maxLength) {
  if (!Array.isArray(value) || value.length === 0) throw err.validation(`${field} 不能为空`);
  const list = value.map((item) => requiredString(item, field, maxLength));
  if (new Set(list).size !== list.length) throw err.validation(`${field} 不能重复`);
  return list;
}

module.exports = {
  pool,
  paginate,
  page,
  findLocation,
  logAction,
  assertWarehouse,
  queryOne,
  uniqueStringList,
  str
};

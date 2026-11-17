const crypto = require('crypto');
const { err } = require('./errors');

const str = (value) => (value === null || value === undefined ? '' : String(value));
const nullable = (value) => (value === null || value === undefined ? null : value);
const bool = (value) => Boolean(value);

function iso(value) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

function normalizeRfid(value, field = 'rfid') {
  if (typeof value !== 'string' || !value.trim()) {
    throw err.validation(`${field} 不能为空`);
  }
  const normalized = value.trim().toUpperCase();
  if (normalized.length > 128) {
    throw err.validation(`${field} 长度不能超过 128`);
  }
  return normalized;
}

function requiredString(value, field, maxLength = 64) {
  if (typeof value !== 'string' || !value.trim()) {
    throw err.validation(`${field} 不能为空`);
  }
  const result = value.trim();
  if (result.length > maxLength) {
    throw err.validation(`${field} 长度不能超过 ${maxLength}`);
  }
  return result;
}

function optionalString(value, field, maxLength = 1000) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw err.validation(`${field} 必须为字符串`);
  if (value.length > maxLength) throw err.validation(`${field} 长度不能超过 ${maxLength}`);
  return value;
}

function requiredInt(value, field) {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw err.validation(`${field} 必须为正整数`);
  }
  return parsed;
}

function parsePagination(query) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? 100 : Number(query.pageSize);
  if (!Number.isInteger(page) || page < 1) throw err.validation('page 必须从 1 开始');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
    throw err.validation('pageSize 必须在 1 到 200 之间');
  }
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function requiredStringArray(value, field, normalize = normalizeRfid) {
  if (!Array.isArray(value) || value.length === 0) {
    throw err.validation(`${field} 不能为空`);
  }
  const list = value.map((item) => normalize(item, field));
  if (new Set(list).size !== list.length) {
    throw err.validation(`${field} 不能重复`);
  }
  return list;
}

function makeId(prefix) {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = crypto.randomBytes(5).toString('hex').toUpperCase();
  return `${prefix}-${timestamp}-${random}`;
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function sha256Buffer(input) {
  return crypto.createHash('sha256').update(input).digest();
}

function formatDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const shanghaiDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

function shanghaiDayKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return shanghaiDate.format(date);
}

function overdueDays(dueAt) {
  const due = shanghaiDayKey(dueAt);
  const today = shanghaiDayKey(new Date());
  if (!due || !today) return null;
  const diff = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / 86400000;
  return diff > 0 ? Math.floor(diff) : 0;
}

module.exports = {
  str,
  nullable,
  bool,
  iso,
  normalizeRfid,
  requiredString,
  optionalString,
  requiredInt,
  parsePagination,
  requiredStringArray,
  makeId,
  sha256Hex,
  sha256Buffer,
  formatDate,
  stableStringify,
  overdueDays
};

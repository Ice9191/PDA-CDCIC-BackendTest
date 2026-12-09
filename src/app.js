const express = require('express');
require('express-async-errors');
const helmet = require('helmet');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');

const { pool } = require('./db');
const { err, errorHandler } = require('./errors');
const { sendSuccess, sendError } = require('./response');
const {
  login,
  logout,
  authenticate,
  requireAnyPermission,
  menuPermissionsFor
} = require('./auth');
const { requiredString } = require('./utils');

const putawayRoutes = require('./routes/putaway');
const pickingRoutes = require('./routes/picking');
const returnRoutes = require('./routes/returns');
const tempRoutes = require('./routes/temp');
const otherRoutes = require('./routes/other');
const { router: inventoryRoutes, overdueRouter } = require('./routes/inventory');
const openRoutes = require('./routes/open');

const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(cors());

app.use((req, res, next) => {
  if (['/login', '/health', '/user-info'].includes(req.path) ||
      req.path.startsWith('/open/') ||
      req.path === '/v1/wms/smtl/open/alarm/sync') {
    req.modernApi = true;
  }
  next();
});

app.use(express.json({ limit: '1mb' }));

app.use('/login', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, code: 429, message: '登录尝试过于频繁，请稍后再试', data: null }
}));

app.use('/health', rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, code: 429, message: '请求过于频繁，请稍后再试', data: null }
}));

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1 AS ok');
    return sendSuccess(res, true);
  } catch (error) {
    console.error('[health]', error);
    throw err.unavailable('数据库尚未就绪');
  }
});

app.post('/login', login);

app.get('/user-info', authenticate, (req, res) => {
  return sendSuccess(res, {
    userName: req.auth.userName,
    userRole: req.auth.userRole,
    expiresAt: req.auth.expiresAt,
    menuPermissions: menuPermissionsFor(req.auth.permissions)
  });
});

app.use('/open', openRoutes);
app.use('/v1/wms/smtl/open/alarm/sync', openRoutes.alarmInboundRouter);

app.use('/api/v1', rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' } }
}));

app.get('/api/v1/health', async (req, res) => {
  try {
    await pool.query('SELECT 1 AS ok');
    res.json({ data: { status: 'ok' } });
  } catch (error) {
    console.error('[health]', error);
    throw err.unavailable('数据库尚未就绪');
  }
});

app.post('/api/v1/auth/login', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: '登录尝试过于频繁，请稍后再试' } }
}), login);

app.use('/api/v1', authenticate);

app.post('/api/v1/auth/logout', logout);

app.get('/api/v1/me', (req, res) => {
  res.json({
    data: {
      userName: req.auth.userName,
      userRole: req.auth.userRole,
      permissions: req.auth.permissions,
      menuPermissions: menuPermissionsFor(req.auth.permissions)
    }
  });
});

app.get('/api/v1/locations/:code', requireAnyPermission(
  'putaway.read',
  'picking.read',
  'returns.read',
  'tempBorrow.read',
  'tempReturn.read',
  'otherPicking.read',
  'otherPutaway.read'
), async (req, res) => {
  const code = requiredString(req.params.code, 'code', 64);
  const warehouse = req.query.warehouse
    ? requiredString(req.query.warehouse, 'warehouse', 64)
    : req.auth.warehouseCode;
  if (warehouse !== req.auth.warehouseCode) {
    throw err.conflict('LOCATION_NOT_IN_WAREHOUSE', '实际货位不属于当前授权仓库');
  }
  const [rows] = await pool.query(
    'SELECT code, warehouse_code, enabled FROM locations WHERE code = ?',
    [code]
  );
  const location = rows[0];
  if (!location || !location.enabled) throw err.notFound('货位不存在或已停用');
  if (location.warehouse_code !== warehouse) {
    throw err.conflict('LOCATION_NOT_IN_WAREHOUSE', '实际货位不属于本单据的目标仓库');
  }
  res.json({ data: { code: location.code, warehouse: location.warehouse_code } });
});

app.use('/api/v1/putaway-orders', putawayRoutes);
app.use('/api/v1/picking-orders', pickingRoutes);
app.use('/api/v1/return-putaway-orders', returnRoutes);
app.use('/api/v1/temp', tempRoutes);
app.use('/api/v1', otherRoutes);
app.use('/api/v1/inventory', inventoryRoutes);
app.use('/api/v1/overdue-alerts', overdueRouter);

app.use('/api/v1', (req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
});

app.use((req, res) => {
  sendError(req, res, 404, 'NOT_FOUND', '接口不存在');
});

app.use(errorHandler);

module.exports = app;

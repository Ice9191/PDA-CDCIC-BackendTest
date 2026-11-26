const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool } = require('./db');
const { err } = require('./errors');
const { sendSuccess } = require('./response');
const { makeId, sha256Buffer, str, iso } = require('./utils');

const SESSION_TTL_MS = 10 * 60 * 1000;

const MENU_SECTIONS = [
  {
    title: '入库管理',
    items: [
      { route: 'PutawayList', title: '工器具上架', menuPermission: 'putaway.read' }
    ]
  },
  {
    title: '工单作业',
    items: [
      { route: 'PickingList', title: '工单拣选', menuPermission: 'picking.read' },
      { route: 'ReturnList', title: '工单归还上架', menuPermission: 'returns.read' }
    ]
  },
  {
    title: '临时借还',
    items: [
      { route: 'TempBorrow', title: '临时借出', menuPermission: 'tempBorrow.read' },
      { route: 'TempReturn', title: '临时归还', menuPermission: 'tempReturn.read' }
    ]
  },
  {
    title: '其他作业',
    items: [
      { route: 'OtherPickingList', title: '其他拣选', menuPermission: 'otherPicking.read' },
      { route: 'OtherPutawayList', title: '其他上架', menuPermission: 'otherPutaway.read' }
    ]
  },
  {
    title: '库存管理',
    items: [
      { route: 'StockDetailList', title: '库存明细', menuPermission: 'inventory.read' }
    ]
  },
  {
    title: '告警记录',
    items: [
      { route: 'OverdueAlertList', title: '超期告警', menuPermission: 'overdueAlerts.read' }
    ]
  }
];

function menuPermissionsFor(permissions = []) {
  const granted = new Set(permissions);
  return MENU_SECTIONS.map((section) => {
    const items = section.items.map((item) => ({
      route: item.route,
      title: item.title,
      menuPermission: item.menuPermission,
      allowed: granted.has(item.menuPermission)
    }));
    return {
      title: section.title,
      allowed: items.some((item) => item.allowed),
      items
    };
  });
}

function tokenDigest(token) {
  return crypto.createHash('sha256').update(token).digest();
}

async function defaultWarehouse(connection = pool) {
  const [rows] = await connection.query(
    'SELECT code, name FROM warehouses WHERE enabled = TRUE AND is_default = TRUE LIMIT 1'
  );
  if (!rows.length) {
    throw err.unavailable('服务端尚未配置有效默认仓库');
  }
  return { code: rows[0].code, name: rows[0].name };
}

async function permissionsOf(connection, roleCode) {
  const [rows] = await connection.query(
    `SELECT p.code
       FROM role_permissions rp
       JOIN permissions p ON p.code = rp.permission_code
      WHERE rp.role_code = ?
      ORDER BY p.code`,
    [roleCode]
  );
  return rows.map((row) => row.code);
}

async function login(req, res) {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
    throw err.validation('请输入账号和密码');
  }

  const [users] = await pool.query(
    `SELECT u.id, u.username, u.name, u.password_hash, u.role_code, u.organization_code,
            u.enabled AS user_enabled,
            r.name AS role_name, r.enabled AS role_enabled, r.data_scope,
            o.enabled AS org_enabled
       FROM users u
       JOIN roles r ON r.code = u.role_code
       JOIN organizations o ON o.code = u.organization_code
      WHERE u.username = ?`,
    [username.trim()]
  );
  const user = users[0];
  if (!user || !user.user_enabled || !user.role_enabled || !user.org_enabled) {
    throw err.invalidCredentials();
  }

  const validPassword = await bcrypt.compare(password, user.password_hash);
  if (!validPassword) {
    throw err.invalidCredentials();
  }

  const warehouse = await defaultWarehouse();
  const permissions = await permissionsOf(pool, user.role_code);
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await pool.query(
    `INSERT INTO auth_sessions (id, user_id, token_hash, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, UTC_TIMESTAMP(3), ?, NULL)`,
    [makeId('SESSION'), user.id, tokenDigest(token), expiresAt]
  );

  if (req.modernApi) {
    return sendSuccess(res, {
      userName: user.name,
      userRole: user.role_name,
      token,
      expiresAt: expiresAt.toISOString(),
      menuPermissions: menuPermissionsFor(permissions)
    }, '登录成功');
  }

  return res.json({
    data: {
      userId: user.id,
      userName: user.name,
      userRole: user.role_name,
      token,
      expiresAt: expiresAt.toISOString(),
      warehouseCode: warehouse.code,
      warehouseName: warehouse.name,
      permissions,
      menuPermissions: menuPermissionsFor(permissions)
    }
  });
}

async function logout(req, res) {
  await pool.query(
    'UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3) WHERE token_hash = ? AND revoked_at IS NULL',
    [req.auth.tokenHash]
  );
  res.json({ data: { status: 'ok' } });
}

async function loadIdentity(token) {
  const tokenHash = tokenDigest(token);
  const [rows] = await pool.query(
    `SELECT s.id AS session_id, s.user_id, s.expires_at,
            u.name AS user_name, u.role_code, u.organization_code,
            r.name AS role_name, r.data_scope
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       JOIN roles r ON r.code = u.role_code
       JOIN organizations o ON o.code = u.organization_code
      WHERE s.token_hash = ?
        AND s.revoked_at IS NULL
        AND s.expires_at > UTC_TIMESTAMP(3)
        AND u.enabled = TRUE
        AND r.enabled = TRUE
        AND o.enabled = TRUE`,
    [tokenHash]
  );
  if (!rows.length) return null;

  const row = rows[0];
  const warehouse = await defaultWarehouse();
  return {
    sessionId: row.session_id,
    userId: row.user_id,
    userName: row.user_name,
    userRole: row.role_name,
    roleCode: row.role_code,
    organizationCode: row.organization_code,
    dataScope: row.data_scope,
    expiresAt: iso(row.expires_at),
    warehouseCode: warehouse.code,
    warehouseName: warehouse.name,
    tokenHash,
    permissions: await permissionsOf(pool, row.role_code)
  };
}

async function authenticate(req, res, next) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) {
    return next(err.unauthenticated());
  }
  try {
    const identity = await loadIdentity(match[1].trim());
    if (!identity) {
      return next(err.unauthenticated());
    }
    req.auth = identity;
    return next();
  } catch (error) {
    return next(error);
  }
}

function requirePermission(code) {
  return (req, res, next) => {
    if (!req.auth || !req.auth.permissions.includes(code)) {
      return next(err.forbidden(`缺少权限：${code}`));
    }
    return next();
  };
}

function requireAnyPermission(...codes) {
  return (req, res, next) => {
    if (!req.auth || !codes.some((code) => req.auth.permissions.includes(code))) {
      return next(err.forbidden('缺少执行此操作的权限'));
    }
    return next();
  };
}

async function allowedOrgCodes(connection, auth) {
  if (auth.dataScope === 'ALL') return null;
  if (auth.dataScope === 'SELF') return [auth.organizationCode];
  const [rows] = await connection.query(
    `WITH RECURSIVE scope(code) AS (
       SELECT code FROM organizations WHERE code = ?
       UNION
       SELECT o.code FROM organizations o JOIN scope s ON o.parent_code = s.code
     )
     SELECT code FROM scope`,
    [auth.organizationCode]
  );
  return rows.map((row) => row.code);
}

async function orgFilter(connection, auth, alias) {
  const codes = await allowedOrgCodes(connection, auth);
  if (codes === null) return { sql: '', params: [] };
  if (!codes.length) return { sql: ' AND 1 = 0', params: [] };
  return { sql: ` AND ${alias}.organization_code IN (?)`, params: [codes] };
}

module.exports = {
  login,
  logout,
  authenticate,
  requirePermission,
  requireAnyPermission,
  menuPermissionsFor,
  orgFilter,
  defaultWarehouse,
  sha256Buffer
};

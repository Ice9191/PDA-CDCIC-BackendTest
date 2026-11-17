class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}

const err = {
  validation: (message = '请求参数不合法') => new AppError(400, 'VALIDATION_ERROR', message),
  unauthenticated: (message = '登录状态无效，请重新登录') => new AppError(401, 'UNAUTHENTICATED', message),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', '账号或密码不正确'),
  forbidden: (message = '没有执行此操作的权限') => new AppError(403, 'FORBIDDEN', message),
  notFound: (message = '未找到对应记录') => new AppError(404, 'NOT_FOUND', message),
  conflict: (code, message) => new AppError(409, code, message),
  unsupportedSource: () => new AppError(400, 'UNSUPPORTED_SOURCE', '当前来源不支持此操作'),
  rateLimited: () => new AppError(429, 'RATE_LIMITED', '请求过于频繁，请稍后再试'),
  unavailable: (message = '服务暂不可用') => new AppError(503, 'SERVICE_UNAVAILABLE', message)
};

function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    return next(error);
  }

  if (error instanceof AppError) {
    return res.status(error.status).json({ error: { code: error.code, message: error.message } });
  }

  if (error && (error.type === 'entity.parse.failed' || error instanceof SyntaxError)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'JSON 格式不合法' } });
  }

  if (error && error.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({ error: { code: 'STATE_CONFLICT', message: '记录已存在或状态已变化' } });
  }

  console.error('[unhandled]', error);
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: '服务端处理失败' } });
}

module.exports = { AppError, err, errorHandler };

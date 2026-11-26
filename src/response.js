function sendSuccess(res, data, message = null) {
  return res.json({
    success: true,
    code: 200,
    message,
    data
  });
}

function sendError(req, res, status, code, message) {
  if (req && req.modernApi) {
    return res.status(status).json({
      success: false,
      code: typeof code === 'number' ? code : status,
      message,
      data: null
    });
  }

  return res.status(status).json({
    error: { code, message }
  });
}

module.exports = { sendSuccess, sendError };

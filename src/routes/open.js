const express = require('express');

const router = express.Router();

router.use(require('./open/toolLibrary'));
router.use(require('./open/stock'));
router.use(require('./open/putaway'));
router.use(require('./open/picking'));
router.use(require('./open/otherPicking'));
router.use(require('./open/otherPutaway'));
router.use(require('./open/returnPutaway'));
router.use(require('./open/tempBorrow'));
router.use(require('./open/tempReturn'));

module.exports = router;
module.exports.alarmInboundRouter = require('./open/toolLibrary').alarmInboundRouter;

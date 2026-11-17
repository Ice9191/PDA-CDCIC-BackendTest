const app = require('./app');
const config = require('./config');

app.listen(config.port, () => {
  console.log(`PDA API 已启动：http://0.0.0.0:${config.port}/api/v1`);
});

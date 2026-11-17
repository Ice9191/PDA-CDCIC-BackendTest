const bcrypt = require('bcryptjs');
const config = require('../src/config');

const password = process.argv[2] || config.seedPassword;
if (!password) {
  console.error('用法：npm run hash -- <密码>  或在 .env 中配置 SEED_PASSWORD');
  process.exit(1);
}

console.log(bcrypt.hashSync(password, 12));

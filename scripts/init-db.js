const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const config = require('../src/config');

const dbName = config.db.database;
if (!/^[A-Za-z0-9_]+$/.test(dbName)) {
  console.error('DB_NAME 只能包含字母、数字和下划线');
  process.exit(1);
}
if (!config.seedPassword) {
  console.error('请先在 .env 中配置 SEED_PASSWORD，或使用 npm run hash -- <密码> 生成哈希后手工导入');
  process.exit(1);
}

const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const seed = fs.readFileSync(path.join(__dirname, '..', 'db', 'seed-demo.sql'), 'utf8');
const passwordHash = bcrypt.hashSync(config.seedPassword, 12);
const escapedHash = `'${passwordHash.replace(/'/g, "''")}'`;

async function main() {
  const admin = await mysql.createConnection({
    ...config.db,
    database: undefined,
    multipleStatements: true
  });
  try {
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs`
    );
  } finally {
    await admin.end();
  }

  const connection = await mysql.createConnection({
    ...config.db,
    database: dbName,
    multipleStatements: true
  });
  try {
    await connection.query(schema);
    await connection.query(`SET @pda_seed_password_hash = ${escapedHash};\n${seed}`);
  } finally {
    await connection.end();
  }

  console.log(`数据库 ${dbName} 初始化完成，登录账号：pda_demo`);
}

main().catch((error) => {
  console.error('数据库初始化失败：', error.message);
  process.exitCode = 1;
});

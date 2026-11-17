require('dotenv').config();

const readInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

module.exports = {
  port: readInt(process.env.PORT, 8080),
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: readInt(process.env.DB_PORT, 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'pda_demo',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    timezone: 'Z',
    charset: 'utf8mb4'
  },
  seedPassword: process.env.SEED_PASSWORD || ''
};

const mysql = require('mysql2/promise');
const config = require('../src/config');

const MOCK_WAREHOUSE_CODE = 'MOCK_WH_HSG';
const MOCK_WAREHOUSE_NAME = '工器具浒墅关库';
const MOCK_LOCATIONS = ['A-01-01', 'A-01-02', 'A-02-01', 'B-01-01'];
const MOCK_COUNT = 100;
const DB_STATUSES = [
  '在库', '待拣选', '已备货', '已借出', '待上架',
  '已送检', '已送修', '已报废', '已退货', '已遗失', '盘亏'
];
// 对接文档演示明细：RFID 使用 GW 业务编码，物资编码为 27/28 开头的 12 位数字。
const FEATURED = [
  ['GW0040002', '270000000002', '在库'],
  ['GW0040003', '270000000003', '已借出'],
  ['GW0040004', '270000000004', '已送检'],
  ['GW0040005', '280000000001', '在库']
];

const materials = [
  ['270000000001', '活动扳手', '12寸', '把', '工器具', true, 12],
  ['270000000002', '扭矩扳手', '5-50N·m', '把', '工器具', true, 12],
  ['270000000003', '绝缘扳手', '10mm', '把', '手工具', true, 6],
  ['270000000004', '数字万用表', '通用型', '台', '仪表', true, 12],
  ['270000000005', '斜口钳', '6寸', '把', '手工具', false, null],
  ['270000000006', '绝缘手套', '通用型', '副', '防护用品', false, null],
  ['270000000007', '钢卷尺', '5m', '把', '量具', true, 24],
  ['270000000008', '验电器', '10kV', '台', '仪表', true, 6],
  ['270000000009', '警示牌', '通用型', '块', '防护用品', false, null],
  ['280000000001', '力矩测试仪', '0-100N·m', '台', '仪表', true, 12]
];

const now = new Date();
const day = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(now.getTime() - n * day);
const daysAhead = (n) => new Date(now.getTime() + n * day);

async function main() {
  const connection = await mysql.createConnection(config.db);
  try {
    await connection.query(
      `INSERT IGNORE INTO warehouses (code, name, enabled, is_default)
       VALUES (?, ?, TRUE, FALSE)`,
      [MOCK_WAREHOUSE_CODE, MOCK_WAREHOUSE_NAME]
    );

    for (const code of MOCK_LOCATIONS) {
      await connection.query(
        `INSERT IGNORE INTO locations (warehouse_code, code, name, enabled)
         VALUES (?, ?, ?, TRUE)`,
        [MOCK_WAREHOUSE_CODE, code, `${MOCK_WAREHOUSE_NAME} ${code}`]
      );
    }

    for (const material of materials) {
      await connection.query(
        `INSERT INTO materials
           (code, description, specification, unit, category, requires_inspection, inspection_cycle_months, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           description = VALUES(description),
           specification = VALUES(specification),
           unit = VALUES(unit),
           category = VALUES(category),
           requires_inspection = VALUES(requires_inspection),
           inspection_cycle_months = VALUES(inspection_cycle_months),
           updated_at = VALUES(updated_at)`,
        [...material, now]
      );
    }

    const inventoryRows = [];
    for (let i = 0; i < MOCK_COUNT; i += 1) {
      const featured = FEATURED[i];
      const material = featured
        ? materials.find((item) => item[0] === featured[1])
        : materials[i % materials.length];
      const status = featured ? featured[2] : DB_STATUSES[i % DB_STATUSES.length];
      const isBad = featured ? false : status === '已报废' || (i > 0 && i % 11 === 0);
      const faultDescription = isBad ? `模拟故障描述 ${i + 1}` : null;
      const firstInspectionDate = daysAgo(180 - (i % 30));
      const nextInspectionDate = material[5] ? daysAhead(10 + (i % 6) * 30) : null;
      const createdAt = daysAgo(60 + (i % 30));
      const updatedAt = daysAgo(i % 30);

      inventoryRows.push([
        featured ? featured[0] : `GW${String(i + 1).padStart(7, '0')}`,
        material[0],
        `MOCK_BATCH_${String(Math.floor(i / 10) + 1).padStart(2, '0')}`,
        MOCK_WAREHOUSE_CODE,
        MOCK_LOCATIONS[i % MOCK_LOCATIONS.length],
        status,
        isBad ? '坏件' : '好件',
        faultDescription,
        firstInspectionDate,
        nextInspectionDate,
        createdAt,
        updatedAt
      ]);
    }

    const placeholders = inventoryRows
      .map(() => '(?,?,?,?,?,?,?,?,?,?,NULL,?,?)')
      .join(',');

    await connection.query(
      `INSERT INTO inventory
         (rfid, material_code, batch_no, warehouse_code, location_code,
          inventory_status, tool_condition, fault_description,
          first_inspection_date, next_inspection_date, deleted_at, created_at, updated_at)
       VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE
         material_code = VALUES(material_code),
         batch_no = VALUES(batch_no),
         warehouse_code = VALUES(warehouse_code),
         location_code = VALUES(location_code),
         inventory_status = VALUES(inventory_status),
         tool_condition = VALUES(tool_condition),
         fault_description = VALUES(fault_description),
         first_inspection_date = VALUES(first_inspection_date),
         next_inspection_date = VALUES(next_inspection_date),
         deleted_at = NULL,
         updated_at = VALUES(updated_at)`,
      inventoryRows.flat()
    );

    const [[countRow]] = await connection.query(
      `SELECT COUNT(*) AS total
         FROM inventory
        WHERE warehouse_code = ? AND deleted_at IS NULL`,
      [MOCK_WAREHOUSE_CODE]
    );
    console.log(`IF-002 mock 数据写入完成：${countRow.total} 条（仓库：${MOCK_WAREHOUSE_NAME}）`);
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error('IF-002 mock 数据写入失败：', error.message);
  process.exitCode = 1;
});

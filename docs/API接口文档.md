# PDA 服务端接口文档

版本：1.0  
适用服务：`c:/Users/s1340/Desktop/App1`（Express + MySQL 8 + Node.js 18+）  
更新时间：2026-11-17

本文档描述当前服务端**已经实现**的 HTTP 接口、参数、响应字段、状态码和业务约束。

---

## 1. 基础信息

### 1.1 基础地址

所有接口前缀：

```text
http(s)://<主机>:<端口>/api/v1
```

本地默认：

```text
http://127.0.0.1:8080/api/v1
```

请求与响应编码为 UTF-8 JSON，请求体上限 1 MB。已启用 CORS 与安全响应头。

另提供兼容 `docs/login-api.md` 客户端的根路径接口：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 连接测试，返回 `{ "success": true, "code": 200, "message": null, "data": true }` |
| POST | `/login` | 登录，返回 `{ "success": true, "code": 200, "message": "登录成功", "data": { "userName": "...", "userRole": "...", "token": "...", "expiresAt": "...", "menuPermissions": [...] } }`。`expiresAt` 为 Token 到期时间，有效期 10 分钟 |
| GET | `/user-info` | 受保护接口，需 `Authorization: Bearer <token>`，返回当前人员信息和菜单权限，可用于冷启动 Token 校验 |

`menuPermissions` 是与客户端 `MenuSectionData` 一致的双层结构，新客户端接口不提供按钮级权限：

```json
{
  "menuPermissions": [
    {
      "title": "入库管理",
      "allowed": true,
      "items": [
        {
          "route": "PutawayList",
          "title": "工器具上架",
          "menuPermission": "putaway.read",
          "allowed": true
        }
      ]
    }
  ]
}
```

分组字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `title` | String | 分组标题，如“入库管理” |
| `allowed` | Boolean | 分组下是否至少有一个菜单项可见 |
| `items` | Array | 该分组下的菜单项列表 |

菜单项字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `route` | String | 客户端菜单路由名 |
| `title` | String | 菜单项标题 |
| `menuPermission` | String | 后端菜单权限码 |
| `allowed` | Boolean | 当前用户是否可显示该菜单项 |

分组与菜单项映射：

| 分组 | route | 菜单项 | menuPermission |
| --- | --- | --- | --- |
| 入库管理 | `PutawayList` | 工器具上架 | `putaway.read` |
| 工单作业 | `PickingList` | 工单拣选 | `picking.read` |
| 工单作业 | `ReturnList` | 工单归还上架 | `returns.read` |
| 临时借还 | `TempBorrow` | 临时借出 | `tempBorrow.read` |
| 临时借还 | `TempReturn` | 临时归还 | `tempReturn.read` |
| 其他作业 | `OtherPickingList` | 其他拣选 | `otherPicking.read` |
| 其他作业 | `OtherPutawayList` | 其他上架 | `otherPutaway.read` |
| 库存管理 | `StockDetailList` | 库存明细 | `inventory.read` |
| 告警记录 | `OverdueAlertList` | 超期告警 | `overdueAlerts.read` |

根路径接口错误响应统一为 `{ "success": false, "code": <HTTP状态码>, "message": "...", "data": null }`；原有 `/api/v1` 接口响应格式保持不变。

### 1.2 演示账号

演示数据由 `db/seed-demo.sql` 创建：

| 项 | 值 |
| --- | --- |
| 登录账号 | `pda_demo` |
| 人员工号 | `DEMO0001` |
| 密码 | 初始化时 `.env` 中的 `SEED_PASSWORD` |
| 额外登录账号 | `admin` / `123456` |
| admin 人员姓名 | 系统管理员 |
| 菜单权限演示账号 | `zhangsan` / `123456` |
| zhangsan 人员姓名 | 张三 |
| 默认仓库 | `DEMO_WH` / 数据库演示工具库 |
| 有效货位 | `DEMO_A01`、`DEMO_A02`、`DEMO_A03` |

### 1.3 健康检查

```http
GET /api/v1/health
```

无需认证，真实执行数据库连通性检查。

成功：

```json
{
  "data": {
    "status": "ok"
  }
}
```

数据库不可用时返回 `503 SERVICE_UNAVAILABLE`。

---

## 2. 公共协议

### 2.1 响应格式

成功响应必须包含 `data`，即使没有业务数据：

```json
{
  "data": {
    "status": "ok"
  }
}
```

错误响应使用对应 HTTP 状态，不返回空 204：

```json
{
  "error": {
    "code": "LOCATION_NOT_IN_WAREHOUSE",
    "message": "实际货位不属于本单据的目标仓库"
  }
}
```

`message` 为可直接展示的中文说明，不返回 SQL、密码或堆栈信息。

### 2.2 认证

除以下接口外，全部接口要求 Bearer Token：

- `GET /api/v1/health`
- `POST /api/v1/auth/login`

请求头：

```http
Authorization: Bearer <token>
```

Token 规则：

| 项 | 说明 |
| --- | --- |
| 生成 | 登录时由服务端生成随机凭证 |
| 存储 | 数据库只保存 SHA-256 摘要 |
| 有效期 | 10 分钟，按登录响应 `expiresAt` 返回 |
| 注销 | `POST /auth/logout` 撤销当前 Token |
| 失效条件 | 过期、已撤销、用户/角色/组织被停用 |
| 刷新 | 不提供刷新接口，过期后重新登录 |

客户端收到 `401 UNAUTHENTICATED` 或 `401 INVALID_CREDENTIALS` 时应清理本地登录会话。

### 2.3 分页

所有列表 GET 接口统一支持：

| 参数 | 类型 | 默认值 | 约束 |
| --- | --- | --- | --- |
| `page` | number | 1 | 整数，≥1 |
| `pageSize` | number | 100 | 整数，1～200 |

分页响应：

```json
{
  "data": {
    "items": [],
    "page": 1,
    "pageSize": 100,
    "total": 0
  }
}
```

`total` 为当前授权范围与仓库范围内的总数，不是当前页条数。服务端排序稳定，最终以单号或唯一标识排序。PDA 可在完整授权列表上继续执行本地组合筛选。

### 2.4 字段类型约定

| 记号 | 含义 |
| --- | --- |
| `S` | 字符串；非可空字段的空值返回 `""` |
| `N` | 数字 |
| `B` | 布尔值 |
| `ISO` | ISO 8601 UTC 时间字符串，例如 `2026-11-17T01:30:00.000Z`；尚未发生的时间返回 `""` |
| `D` | `yyyy-MM-dd` 日期字符串，可空时返回 `null` |
| `S?` / `N?` / `B?` | 可空字段，返回 `null` |

时间均由服务端生成。业务自然日按 `Asia/Shanghai` 解释。

### 2.5 RFID 约定

- 输入 RFID 会去首尾空白并转为大写后匹配。
- 响应返回数据库规范形式。
- RFID 长度不超过 128。
- 同一 RFID 不允许重新建档、物理删除或复用历史 RFID。
- 单据明细中的 RFID 不允许重复提交。

### 2.6 限流

| 范围 | 规则 |
| --- | --- |
| 全部 `/api/v1` | 60 秒 600 次 |
| 登录接口 | 15 分钟 20 次，叠加全局限流 |

超过限制返回 `429 RATE_LIMITED`。

### 2.7 错误码

| HTTP | code | 说明 |
| ---: | --- | --- |
| 400 | `VALIDATION_ERROR` | JSON、字段类型、分页、空字符串、重复 RFID 等不合法 |
| 400 | `UNSUPPORTED_SOURCE` | 其他作业来源类型不支持 |
| 401 | `UNAUTHENTICATED` | 缺少、过期或已注销 Token |
| 401 | `INVALID_CREDENTIALS` | 账号或密码错误 |
| 403 | `FORBIDDEN` | 缺少权限、访问其他仓库或其他组织数据 |
| 404 | `NOT_FOUND` | 单据、RFID、货位或接口不存在 |
| 404 | `RFID_NOT_IN_ORDER` | RFID 不属于指定单据 |
| 409 | `ORDER_CLOSED` | 单据/任务已关闭，或异常单据不能启动 |
| 409 | `STATE_CONFLICT` | 状态已变化、参数冲突、重复内容不一致 |
| 409 | `TOOL_BLOCKED` | 器具质量、库存或送检状态不允许 |
| 409 | `RFID_RESERVED` | RFID 已被其他单据占用 |
| 409 | `LOCATION_NOT_IN_WAREHOUSE` | 货位不属于当前单据目标仓库 |
| 409 | `REQUEST_ID_REUSED` | 同 `requestId` 对应不同创建内容 |
| 429 | `RATE_LIMITED` | 请求频率超过限制 |
| 500 | `INTERNAL_ERROR` | 未捕获服务端异常 |
| 503 | `SERVICE_UNAVAILABLE` | 数据库未就绪或未配置默认仓库 |

### 2.8 权限码

角色权限来自数据库 `role_permissions`，与客户端传来的角色、姓名、仓库文字无关。

```text
putaway.read          putaway.write
picking.read          picking.write
returns.read          returns.write
tempBorrow.read       tempBorrow.write
tempReturn.read       tempReturn.write
otherPicking.read     otherPicking.write
otherPutaway.read     otherPutaway.write
inventory.read        inventory.write
overdueAlerts.read
```

---

## 3. 接口总览

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | `/api/v1/health` | 无 | 健康检查 |
| POST | `/api/v1/auth/login` | 无 | 登录 |
| POST | `/api/v1/auth/logout` | 已登录 | 注销 |
| GET | `/api/v1/me` | 已登录 | 当前人员与权限 |
| GET | `/api/v1/locations/:code` | 任一业务 read | 货位校验 |
| GET | `/api/v1/putaway-orders` | `putaway.read` | 普通上架单列表 |
| GET | `/api/v1/putaway-orders/:orderNo` | `putaway.read` | 普通上架单详情 |
| POST | `/api/v1/putaway-orders/confirm` | `putaway.write` | 普通上架逐件确认 |
| GET | `/api/v1/picking-orders` | `picking.read` | 工单拣选列表 |
| GET | `/api/v1/picking-orders/:orderNo` | `picking.read` | 工单拣选详情 |
| POST | `/api/v1/picking-orders/confirm` | `picking.write` | 工单拣选批次确认 |
| POST | `/api/v1/picking-orders/:orderNo/close` | `picking.write` | 关闭拣选单 |
| GET | `/api/v1/return-putaway-orders` | `returns.read` | 工单归还上架列表 |
| GET | `/api/v1/return-putaway-orders/:orderNo` | `returns.read` | 工单归还上架详情 |
| POST | `/api/v1/return-putaway-orders/confirm` | `returns.write` | 归还上架逐件确认 |
| GET | `/api/v1/temp/available-tools` | `tempBorrow.read` | 可借器具列表 |
| GET | `/api/v1/temp/borrow-orders` | `tempBorrow.read` | 临时借出单列表 |
| POST | `/api/v1/temp/borrow-orders` | `tempBorrow.write` | 新建临时借出单 |
| POST | `/api/v1/temp/borrow-orders/confirm` | `tempBorrow.write` | 逐件确认借出 |
| GET | `/api/v1/temp/return-orders` | `tempReturn.read` | 临时归还单列表 |
| POST | `/api/v1/temp/return-orders/confirm` | `tempReturn.write` | 逐件直接归还入库 |
| GET | `/api/v1/other-picking-tasks` | `otherPicking.read` | 其他拣选任务列表 |
| POST | `/api/v1/other-picking-tasks/confirm` | `otherPicking.write` | 其他拣选批次确认 |
| GET | `/api/v1/other-putaway-tasks` | `otherPutaway.read` | 其他上架任务列表 |
| POST | `/api/v1/other-putaway-tasks/confirm` | `otherPutaway.write` | 其他上架批次确认 |
| GET | `/api/v1/inventory` | `inventory.read` | 库存明细列表 |
| PATCH | `/api/v1/inventory/:rfid/condition` | `inventory.write` | 变更好坏件 |
| GET | `/api/v1/overdue-alerts` | `overdueAlerts.read` | 超期告警列表 |

---

## 4. 接口详情

### 4.1 公共与认证

#### 4.1.1 健康检查

```http
GET /api/v1/health
```

无参数。成功返回：

```json
{
  "data": {
    "status": "ok"
  }
}
```

#### 4.1.2 登录

```http
POST /api/v1/auth/login
```

请求体：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `username` | S | 是 | 登录账号 |
| `password` | S | 是 | 密码，不保存原文 |

示例：

```json
{
  "username": "pda_demo",
  "password": "<SEED_PASSWORD>"
}
```

成功响应 `data`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `userId` | S | 人员稳定标识 |
| `userName` | S | 显示姓名 |
| `userRole` | S | 角色显示名 |
| `token` | S | Bearer 凭证，仅登录返回 |
| `expiresAt` | ISO | 凭证到期时间 |
| `warehouseCode` | S | 默认仓库编码 |
| `warehouseName` | S | 默认仓库名称 |
| `permissions` | S[] | 当前权限码数组 |
| `menuPermissions` | MenuSectionPermission[] | 首页双层菜单权限，分组含 `title`、`allowed`、`items`，菜单项含 `route`、`title`、`menuPermission`、`allowed` |

#### 4.1.3 注销

```http
POST /api/v1/auth/logout
```

需要 Bearer Token，无请求体。

成功：

```json
{
  "data": {
    "status": "ok"
  }
}
```

#### 4.1.4 当前人员信息

```http
GET /api/v1/me
```

成功响应 `data`：

```json
{
  "data": {
    "userName": "数据库演示材料员",
    "userRole": "材料员",
    "permissions": ["putaway.read", "putaway.write"]
  }
}
```

不返回密码、Token 或菜单图标信息；新客户端的根路径 `/user-info` 会返回 `menuPermissions` 用于菜单过滤。

#### 4.1.5 货位校验

```http
GET /api/v1/locations/{code}?warehouse={warehouseCode}
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- | --- |
| `code` | path | S | 是 | 货位编码 |
| `warehouse` | query | S | 否 | 仓库编码，缺省为当前登录默认仓库 |

成功响应 `data`：

```json
{
  "data": {
    "code": "DEMO_A01",
    "warehouse": "DEMO_WH"
  }
}
```

货位不存在或停用返回 `404`；属于其他仓库返回 `409 LOCATION_NOT_IN_WAREHOUSE`。

---

### 4.2 普通入库上架

#### 4.2.1 普通上架单列表

```http
GET /api/v1/putaway-orders?page=1&pageSize=100
```

权限：`putaway.read`。  
响应：`Page<PutawayOrder>`，每项包含完整 `details`。

#### 4.2.2 普通上架单详情

```http
GET /api/v1/putaway-orders/{orderNo}
```

权限：`putaway.read`。  
响应：`PutawayOrder`。

#### 4.2.3 普通上架逐件确认

```http
POST /api/v1/putaway-orders/confirm
```

权限：`putaway.write`。

请求体：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `orderNo` | S | 是 | 上架单号 |
| `lineNo` | S | 是 | 本单字符串行号 |
| `rfid` | S | 是 | 规范化 RFID |
| `location` | S | 是 | 实际货位编码 |

示例：

```json
{
  "orderNo": "DEMO_PA01",
  "lineNo": "1",
  "rfid": "D17A00000000000000000001",
  "location": "DEMO_A02"
}
```

成功响应：更新后的完整 `PutawayOrder`。

业务约束：

- 仅处理 `INBOUND` 来源上架单。
- `异常` 单据不能启动上架。
- 核对来源入库行、上架明细行和 RFID 三者关联。
- 货位必须属于明细锁定仓库且有效。
- 器具必须为未逻辑删除的好件，库存状态为 `待上架`。
- 成功后明细变为 `已上架`，库存变为 `在库`，表头按完整明细汇总。
- 同一件以相同货位重复提交返回当前结果；不同货位返回 `409`。

---

### 4.3 工单拣选

#### 4.3.1 拣选单列表

```http
GET /api/v1/picking-orders?page=1&pageSize=100
```

权限：`picking.read`。  
响应：`Page<PickingOrderDetail>`。

#### 4.3.2 拣选单详情

```http
GET /api/v1/picking-orders/{orderNo}
```

权限：`picking.read`。  
响应：`PickingOrderDetail`，包含 `order` 与全部 `tools`。

#### 4.3.3 拣选批次确认

```http
POST /api/v1/picking-orders/confirm
```

权限：`picking.write`。

请求体：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `orderNo` | S | 是 | 拣选单号 |
| `rfids` | S[] | 是 | 本批 RFID，非空且不可重复 |

示例：

```json
{
  "orderNo": "DEMO_PK01",
  "rfids": ["D17A00000000000000000004"]
}
```

成功响应：更新后的 `PickingOrderDetail`。

业务约束：

- 只允许所选单据内指定的 RFID。
- 已完成行跳过，不重复计数。
- 关闭单据不能确认。
- 坏件、非 `待拣选` 库存、被其他单据占用的 RFID 均拒绝。
- 成功后明细 `completed=true`，库存变为 `已备货`。
- PDA 拣选不产生实际借出；实际借出由一体机/服务端业务完成。
- 批次中任意一件失败，整批回滚。

#### 4.3.4 关闭拣选单

```http
POST /api/v1/picking-orders/{orderNo}/close
```

权限：`picking.write`，无请求体。

业务约束：

- 只允许存在未完成行且未关闭的单据关闭。
- 已关闭单据返回当前状态。
- 已全部拣选的单据不能关闭。
- 关闭后保留已拣记录，释放未完成行的占用。

---

### 4.4 工单归还上架

#### 4.4.1 归还上架列表

```http
GET /api/v1/return-putaway-orders?page=1&pageSize=100
```

权限：`returns.read`。  
响应：`Page<ReturnOrderDetail>`。

#### 4.4.2 归还上架详情

```http
GET /api/v1/return-putaway-orders/{orderNo}
```

权限：`returns.read`。  
响应：`ReturnOrderDetail`。

#### 4.4.3 归还上架逐件确认

```http
POST /api/v1/return-putaway-orders/confirm
```

权限：`returns.write`。

请求体：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `orderNo` | S | 是 | 独立上架单号 |
| `lineNo` | N | 是 | 正整数行号 |
| `rfid` | S | 是 | 规范化 RFID |
| `locationCode` | S | 是 | 本件实际货位 |

示例：

```json
{
  "orderNo": "DEMO_PA02",
  "lineNo": 1,
  "rfid": "D17A00000000000000000006",
  "locationCode": "DEMO_A02"
}
```

成功响应：更新后的 `ReturnOrderDetail`。

业务约束：

- `orderNo` 是上架单号，`returnOrderNo` 是关联归还单号。
- 一条请求只处理一件。
- 校验本件属于当前上架单且来源归还行存在。
- 坏件、已安排送检的器具不能普通归还上架。
- 成功一件即恢复在库一件，记录实际货位、上架人和服务器时间。
- 明细中的 `canProcess`、`blockedReason` 由服务端计算。

---

### 4.5 临时借还

#### 4.5.1 可借器具列表

```http
GET /api/v1/temp/available-tools?page=1&pageSize=100
```

权限：`tempBorrow.read`。  
只返回当前仓库内有效、可用、未被占用的在库好件。

响应项 `TempTool`：

```json
{
  "rfid": "D17A00000000000000000003",
  "itemCode": "DEMO_M03",
  "name": "绝缘手套",
  "unit": "副",
  "location": "DEMO_A01"
}
```

#### 4.5.2 临时借出单列表

```http
GET /api/v1/temp/borrow-orders?page=1&pageSize=100
```

权限：`tempBorrow.read`。  
响应：`Page<TempBorrowOrder>`，包含全部 `lines`。

#### 4.5.3 新建临时借出单

```http
POST /api/v1/temp/borrow-orders
```

权限：`tempBorrow.write`。  
成功 HTTP 状态：`201`。

请求体：

| 字段 | 类型 | 必填 | 长度 | 说明 |
| --- | --- | --- | --- | --- |
| `requestId` | S | 是 | ≤36 | 客户端生成的稳定 UUID |
| `borrowerEmployeeNo` | S | 是 | ≤64 | 借用人工号，必须解析到启用人员 |
| `workOrderNo` | S | 否 | ≤64 | 可为空字符串 |
| `workshop` | S | 是 | ≤100 | 车间记录文字 |
| `team` | S | 是 | ≤100 | 班组记录文字 |
| `remark` | S | 否 | ≤1000 | 备注 |
| `rfids` | S[] | 是 | 每项 ≤128 | 非空、不可重复的 RFID |

示例：

```json
{
  "requestId": "9f5ad3c0-1e42-4e1a-9c6d-0f2a4f5b7c11",
  "borrowerEmployeeNo": "DEMO0001",
  "workOrderNo": "",
  "workshop": "数据库演示车间",
  "team": "数据库演示班组",
  "remark": "临时借出演示",
  "rfids": [
    "D17A00000000000000000003",
    "D17A00000000000000000009"
  ]
}
```

业务约束：

- `requestId` 相同且内容相同：返回原单据。
- `requestId` 相同但内容不同：返回 `409 REQUEST_ID_REUSED`。
- 创建时原子占用所有目标 RFID，并生成 `TEMPORARY` 来源的其他拣选任务。
- 创建成功后每行 `picked` 由关联拣选结果提供，客户端不得自行标记。

#### 4.5.4 逐件确认借出

```http
POST /api/v1/temp/borrow-orders/confirm
```

权限：`tempBorrow.write`。

请求体：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `orderNo` | S | 是 | 临时借出单号 |
| `lineNo` | N | 是 | 正整数行号 |
| `rfid` | S | 是 | 规范化 RFID |

业务约束：

- 必须本单全部行完成 PDA 拣选后，才能逐件确认借出。
- 成功后库存由 `已备货` 变为 `已借出`。
- 服务端生成借出时间、7 天应还时间、借出流水和操作人。
- 自动生成或追加关联临时归还单，不会因分批借出重复建单。
- 已借出的同一行重复提交返回当前结果。

#### 4.5.5 临时归还单列表

```http
GET /api/v1/temp/return-orders?page=1&pageSize=100
```

权限：`tempReturn.read`。  
响应：`Page<TempReturnOrder>`，包含全部 `lines`。

#### 4.5.6 逐件直接归还入库

```http
POST /api/v1/temp/return-orders/confirm
```

权限：`tempReturn.write`。

请求体：

| 字段 | 类型 | 必填 | 长度 | 说明 |
| --- | --- | --- | --- | --- |
| `orderNo` | S | 是 | ≤64 | 临时归还单号 |
| `lineNo` | N | 是 | — | 正整数行号 |
| `rfid` | S | 是 | ≤128 | 规范化 RFID |
| `borrowOrderNo` | S | 是 | ≤64 | 关联借用单号 |
| `returnerEmployeeNo` | S | 是 | ≤64 | 归还人工号 |
| `location` | S | 是 | ≤64 | 本件实际归还货位 |
| `workOrderNo` | S | 否 | ≤64 | 可为空字符串 |
| `remark` | S | 否 | ≤1000 | 备注 |

示例：

```json
{
  "orderNo": "DEMO_TR01",
  "lineNo": 1,
  "rfid": "D17A00000000000000000008",
  "borrowOrderNo": "DEMO_TB02",
  "returnerEmployeeNo": "DEMO0001",
  "workOrderNo": "",
  "location": "DEMO_A02",
  "remark": "逐件直接入库"
}
```

业务约束：

- 只允许归还本单待还件。
- 货位必须属于本件原锁定仓库且有效。
- 工单号已有值时不能被请求文字擅自替换。
- 成功后库存直接由 `已借出` 恢复为 `在库`。
- 每行独立保存实际货位，不会被表头最后一次输入覆盖。
- 生成归还流水，并关闭对应超期告警。
- 不创建任何其他上架任务。
- 好坏件状态保持原记录，不因归还自动改为好件。

---

### 4.6 其他作业

#### 4.6.1 其他拣选任务列表

```http
GET /api/v1/other-picking-tasks?page=1&pageSize=100
```

权限：`otherPicking.read`。  
响应：`Page<OtherTask>`，仅 `taskKind=PICKING`。

#### 4.6.2 其他拣选批次确认

```http
POST /api/v1/other-picking-tasks/confirm
```

权限：`otherPicking.write`。

请求体：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `sourceNo` | S | 是 | 来源单号 |
| `sourceType` | S | 是 | `TEMPORARY`/`INSPECTION`/`REPAIR`/`SCRAP`/`RETURN` |
| `rfids` | S[] | 是 | 本批 RFID，非空、不可重复 |

成功响应：更新后的 `OtherTask`。

库存目标：

| sourceType | 成功后库存状态 |
| --- | --- |
| `TEMPORARY` | `已备货` |
| `INSPECTION` | `已送检` |
| `REPAIR` | `已送修` |
| `SCRAP` | `已报废`并逻辑删除 |
| `RETURN` | `已退货`并逻辑删除 |

业务约束：

- 任务身份为 `sourceType + sourceNo`，不能只按来源单号查找。
- 来源任务必须 `source_ready=true` 且未关闭。
- 报废需满足在库坏件和来源批准条件。
- 临时拣选不等于确认借出。
- 已完成 RFID 跳过，不重复处理。

#### 4.6.3 其他上架任务列表

```http
GET /api/v1/other-putaway-tasks?page=1&pageSize=100
```

权限：`otherPutaway.read`。  
响应：`Page<OtherTask>`，仅 `taskKind=PUTAWAY`。

#### 4.6.4 其他上架批次确认

```http
POST /api/v1/other-putaway-tasks/confirm
```

权限：`otherPutaway.write`。

请求体：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `sourceNo` | S | 是 | 来源单号 |
| `sourceType` | S | 是 | 仅支持 `INSPECTION`、`REPAIR` |
| `items` | Array | 是 | 逐件货位绑定，非空 |

`items[]`：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `rfid` | S | 是 | 规范化 RFID |
| `location` | S | 是 | 本件实际货位 |

示例：

```json
{
  "sourceNo": "DEMO_INSPECT_BACK",
  "sourceType": "INSPECTION",
  "items": [
    {
      "rfid": "D17A0000000000000000000D",
      "location": "DEMO_A02"
    }
  ]
}
```

业务约束：

- 只支持送检归还、送修归还。
- `TEMPORARY`、`SCRAP`、`RETURN` 返回 `400 UNSUPPORTED_SOURCE`。
- 每件必须单独绑定实际货位，不允许整批共用一个货位。
- 质量不允许的件返回阻断原因，不能被普通上架恢复可借用状态。
- 成功后库存恢复 `在库`。

---

### 4.7 库存与超期告警

#### 4.7.1 库存明细列表

```http
GET /api/v1/inventory?page=1&pageSize=100
```

权限：`inventory.read`。  
返回当前默认仓库、授权范围内未逻辑删除的单件库存记录。

#### 4.7.2 变更好坏件

```http
PATCH /api/v1/inventory/{rfid}/condition
```

权限：`inventory.write`。

路径参数：

| 字段 | 类型 | 必填 |
| --- | --- | --- |
| `rfid` | S | 是 |

请求体：

```json
{
  "condition": "坏件"
}
```

`condition` 仅允许 `好件` 或 `坏件`。

业务约束：

- 只修改质量状态并写审计日志。
- 不自动修改库存流转状态。
- 不自动解除送检、送修或分配占用。
- 不自动清除故障描述。

#### 4.7.3 超期告警列表

```http
GET /api/v1/overdue-alerts?page=1&pageSize=100
```

权限：`overdueAlerts.read`。  
返回未闭环告警。`overdueDays` 由服务端按 `Asia/Shanghai` 自然日计算。

---

## 5. 数据模型

### 5.1 PutawayOrder

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `inboundOrderNo` | S | 关联入库单号 |
| `orderNo` | S | 本业务单据号 |
| `status` | S | `待上架`/`部分上架`/`已上架`/`异常` |
| `operator` | S | 最近一次上架经办人显示名 |
| `putawayTime` | ISO | 最近一次上架时间 |
| `details` | PutawayDetail[] | 完整明细 |

### 5.2 PutawayDetail

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `orderNo` | S | 本业务单据号 |
| `inboundLineNo` | S | 来源入库行号 |
| `lineNo` | S | 本单字符串行号 |
| `status` | S | `待上架`/`已上架` |
| `batchNo` | S | 批次号 |
| `rfid` | S | 规范化 RFID |
| `itemCode` | S | 物资编码 |
| `description` | S | 物资描述 |
| `unit` | S | 计量单位 |
| `warehouse` | S | 锁定仓库编码 |
| `location` | S | 实际货位或推荐货位 |
| `inventoryStatus` | S | 库存状态中文值 |

### 5.3 PickingOrder

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `orderNo` | S | 拣选单号 |
| `status` | S | `UNPICKED`/`PARTIALLY_PICKED`/`PICKED`/`CLOSED` |
| `workshop` | S | 车间显示文字 |
| `borrower` | S | 借用人显示名 |
| `pendingCount` | N | 未完成行数 |
| `plannedDate` | ISO | 计划时间 |
| `totalCount` | N | 完整单据总行数 |
| `pickedCount` | N | 已拣选行数 |
| `workOrderNo` | S | 关联工单号 |
| `createdBy` | S | 创建人显示名 |
| `createdAt` | ISO | 创建时间 |
| `borrowOrderNo` | S | 关联借用单号 |
| `team` | S | 班组显示文字 |

### 5.4 PickingTool

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | N | 本单整数行号 |
| `name` | S | 器具名称 |
| `itemCode` | S | 物资编码 |
| `rfid` | S | 规范化 RFID |
| `location` | S | 推荐货位 |
| `unit` | S | 计量单位 |
| `warehouse` | S | 锁定仓库编码 |
| `condition` | S | `好件`/`坏件` |
| `completed` | B | 本行业务是否已完成 |
| `completedAt` | ISO | 完成时间，未完成为 `""` |
| `canProcess` | B | 当前能否执行拣选 |
| `blockedReason` | S | 不可执行原因，可执行为 `""` |

`PickingOrderDetail = { order: PickingOrder, tools: PickingTool[] }`。

### 5.5 ReturnOrder

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `orderNo` | S | 独立上架单号 |
| `status` | S | `UNRETURNED`/`PARTIALLY_RETURNED`/`RETURNED` |
| `workshop` | S | 车间显示文字 |
| `returner` | S | 归还人显示名 |
| `pendingCount` | N | 待上架行数 |
| `returnedDate` | ISO | 关联归还时间 |
| `totalCount` | N | 完整单据总行数 |
| `returnedCount` | N | 已上架行数 |
| `workOrderNo` | S | 关联工单号 |
| `createdBy` | S | 创建人显示名 |
| `createdAt` | ISO | 创建时间 |
| `returnOrderNo` | S | 关联归还单号 |
| `team` | S | 班组显示文字 |

### 5.6 ReturnTool

字段与 `PickingTool` 相同：`id`、`name`、`itemCode`、`rfid`、`location`、`unit`、`warehouse`、`condition`、`completed`、`completedAt`、`canProcess`、`blockedReason`。

`completed` 表示本件是否已完成上架。`ReturnOrderDetail = { order: ReturnOrder, tools: ReturnTool[] }`。

### 5.7 TempTool

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `rfid` | S | 规范化 RFID |
| `itemCode` | S | 物资编码 |
| `name` | S | 器具名称 |
| `unit` | S | 计量单位 |
| `location` | S | 当前货位编码 |

### 5.8 TempBorrowLine / TempBorrowOrder

`TempBorrowLine`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `lineNo` | N | 本单整数行号 |
| `tool` | TempTool | 器具基本信息 |
| `borrowed` | B | 是否已确认借出 |
| `borrowedAt` | ISO | 借出时间 |
| `picked` | B | 关联 PDA 拣选是否完成 |

`TempBorrowOrder`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `orderNo` | S | 借出单号 |
| `workOrderNo` | S | 工单号，可为空 |
| `borrower` | S | 借用人显示名 |
| `workshop` | S | 车间文字 |
| `team` | S | 班组文字 |
| `remark` | S | 备注 |
| `createdBy` | S | 创建人显示名 |
| `createdAt` | ISO | 创建时间 |
| `status` | S | `草稿`/`已借出` |
| `lines` | TempBorrowLine[] | 完整明细 |

### 5.9 TempReturnLine / TempReturnOrder

`TempReturnLine`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `lineNo` | N | 本单整数行号 |
| `tool` | TempTool | 器具基本信息 |
| `borrowOrderNo` | S | 关联借用单号 |
| `borrower` | S | 借用人显示名 |
| `borrowedAt` | ISO | 借出时间 |
| `returned` | B | 是否已归还 |
| `returnedAt` | ISO | 归还时间 |
| `location` | S | 本件实际归还货位 |

`TempReturnOrder`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `orderNo` | S | 归还单号 |
| `workOrderNo` | S | 关联工单号 |
| `returner` | S | 归还人显示名 |
| `location` | S | 默认货位 |
| `remark` | S | 备注 |
| `createdBy` | S | 创建人显示名 |
| `createdAt` | ISO | 创建时间 |
| `lines` | TempReturnLine[] | 完整明细 |
| `returnerEmployeeNo` | S | 归还人工号 |

### 5.10 OtherTask / OtherTool

`OtherTool`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `rfid` | S | 规范化 RFID |
| `name` | S | 器具名称 |
| `location` | S | 原货位；其他上架完成后为实际货位 |
| `completed` | B | 本行业务是否已完成 |
| `warehouse` | S | 锁定仓库编码 |
| `canProcess` | B | 当前能否执行 |
| `blockedReason` | S | 阻断原因，可执行为 `""` |

`OtherTask`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `sourceNo` | S | 来源单号 |
| `sourceType` | S | 来源类型编码 |
| `date` | ISO | 来源任务时间 |
| `tools` | OtherTool[] | 完整器具行 |
| `closed` | B | 来源任务是否关闭 |

当前响应不返回 `status` 或 `completedCount`，完成状态由 `tools[].completed` 和 `closed` 表达。

### 5.11 StockDetail

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `rfid` | S | 规范化 RFID |
| `itemCode` | S | 物资编码 |
| `description` | S | 物资描述 |
| `specification` | S? | 规格型号 |
| `unit` | S | 计量单位 |
| `category` | S? | 物资分类 |
| `inventoryStatus` | S | 库存状态中文值 |
| `condition` | S | `好件`/`坏件` |
| `faultDescription` | S? | 当前故障描述 |
| `warehouse` | S | 仓库编码 |
| `location` | S? | 货位编码 |
| `requiresInspection` | B? | 是否送检，资料未知为 `null` |
| `inspectionCycle` | S? | 如 `12个月`，未知或免检为 `null` |
| `nextInspectionDate` | D | 下次送检日期 |

### 5.12 OverdueAlert

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `alertId` | S | 告警稳定标识 |
| `alertType` | S | 告警类型 |
| `workOrderNo` | S | 关联工单号，临时业务可为空 |
| `borrowOrderNo` | S | 关联借用单号 |
| `borrower` | S | 借用人显示名 |
| `toolName` | S | 器具名称 |
| `rfid` | S | 规范化 RFID |
| `itemCode` | S | 物资编码 |
| `borrowedAt` | ISO | 实际借出时间 |
| `dueAt` | ISO | 应还时间 |
| `overdueDays` | N? | 服务端计算的超期天数，未超期为 0 |
| `status` | S? | 告警状态 |
| `handlingStatus` | S? | 独立处理状态 |

---

## 6. 枚举与状态码

| 分类 | 值 |
| --- | --- |
| 质量状态 | `好件`、`坏件` |
| 库存状态 | `在库`、`待拣选`、`已备货`、`已借出`、`待上架`、`已送检`、`已送修`、`已报废`、`已退货`、`已遗失`、`盘亏` |
| PutawayOrder.status | `待上架`、`部分上架`、`已上架`、`异常` |
| PutawayDetail.status | `待上架`、`已上架` |
| PickingOrder.status | `UNPICKED`、`PARTIALLY_PICKED`、`PICKED`、`CLOSED` |
| ReturnOrder.status | `UNRETURNED`、`PARTIALLY_RETURNED`、`RETURNED` |
| TempBorrowOrder.status | `草稿`、`已借出` |
| 其他拣选 sourceType | `TEMPORARY`、`INSPECTION`、`REPAIR`、`SCRAP`、`RETURN` |
| 其他上架 sourceType | `INSPECTION`、`REPAIR` |
| 告警 status | 由服务端数据提供，如 `提醒中`、`已催还`、`已闭环` |
| 告警 handlingStatus | 由服务端数据提供，如 `待处理`、`已处理` |

`blockedReason` 可能值：

- 拣选：`拣选单已关闭`、`本件已完成拣选`、`坏件不能执行普通拣选`、`库存状态不允许拣选`、`本件已被其他单据占用`
- 归还上架：`本上架单已完成`、`本件已完成上架`、`坏件不能通过普通归还上架`、`库存状态不允许普通上架`、`已安排送检，不能通过普通归还上架`
- 其他作业：`来源任务已关闭`、`来源单据尚未就绪`、`本件已完成处理`、`库存状态不允许拣选`、`库存状态不允许上架`、`质量不允许的件不能普通上架`

---

## 7. 事务、幂等与业务规则

### 7.1 事务

所有写接口均在数据库事务内完成：

1. 校验权限。
2. 锁定目标单据与相关库存。
3. 核对 RFID、货位、来源合法性。
4. 更新明细、库存与表头状态。
5. 写业务流水和操作日志。
6. 提交；任一步失败整批回滚。

### 7.2 幂等

| 接口 | 幂等行为 |
| --- | --- |
| `POST /putaway-orders/confirm` | 同单同行同 RFID 同货位重复提交返回当前结果；货位不同返回 409 |
| `POST /picking-orders/confirm` | 已完成 RFID 跳过，不重复计数 |
| `POST /return-putaway-orders/confirm` | 同单同行同 RFID 同货位重复提交返回当前结果；货位不同返回 409 |
| `POST /temp/borrow-orders` | 同账号同 `requestId` 同内容返回原单；内容不同返回 409 |
| `POST /temp/borrow-orders/confirm` | 已借出行重复提交返回当前结果 |
| `POST /temp/return-orders/confirm` | 已按同货位归还行重复提交返回当前结果 |
| `POST /other-picking-tasks/confirm` | 已完成 RFID 跳过 |
| `POST /other-putaway-tasks/confirm` | 同 RFID 同货位重复提交返回当前结果 |
| `PATCH /inventory/{rfid}/condition` | 相同好坏件状态返回当前结果 |

客户端不能仅靠禁用按钮防止重复提交，服务端以业务状态和 `requestId` 保证幂等。

### 7.3 业务口径

- 工单拣选成功表示明细已拣选、库存已备货，不表示实际借出。
- 工单归还上架使用独立上架单；一件确认成功即一件恢复在库。
- 临时借出保存后生成 `TEMPORARY` 来源的其他拣选任务，整单拣选完成后逐件确认借出。
- 临时归还逐件填写实际货位并直接恢复在库，不生成其他上架任务。
- 报废、退货为终态，不通过其他上架复活。
- 仓库由服务端带出并锁定；实际货位可调整，但必须属于该仓库且有效。
- 坏件、已安排送检的器具不能通过普通归还上架恢复可借用状态。
- PDA 只查询和执行服务端已存在的任务，不创建送检、送修、报废审批单。
- 业务提交必须联网，不提供离线提交队列。

---

## 8. 联调建议

### 8.1 登录并保存 Token

```powershell
curl -X POST http://127.0.0.1:8080/api/v1/auth/login `
  -H "Content-Type: application/json" `
  -d '{"username":"pda_demo","password":"你的SEED_PASSWORD"}'
```

从响应 `data.token` 取得 Token，后续请求携带：

```http
Authorization: Bearer <token>
```

### 8.2 查询演示入口

```text
普通上架：  DEMO_PA01
工单拣选：  DEMO_PK01
归还上架：  DEMO_PA02
临时借出：  DEMO_TB01
临时归还：  DEMO_TR01 / DEMO_TB02
临时拣选：  DEMO_OP_TEMP01
送检上架：  DEMO_OA_INSPECT（需先由服务端来源业务设置 source_ready）
```

演示 RFID 为 24 位大写十六进制编码，前缀 `D17A`，例如：

```text
D17A00000000000000000001
D17A00000000000000000008
```

### 8.3 常见返回处理

| 场景 | 客户端处理 |
| --- | --- |
| 401 | 清理登录会话并跳转登录 |
| 403 | 提示无权限或数据范围不符 |
| 404 | 刷新列表或提示记录不存在 |
| 409 | 刷新单据后让用户重新确认，不按成功处理 |
| 429 | 退避重试 |
| 5xx | 仅查询接口允许降级到同账号缓存；写接口不得伪造成功 |

---

## 9. 实现说明

- 演示业务数据只存在 MySQL，PDA 不内置模拟数据，不在网络失败后生成本地成功结果。
- 列表接口当前只暴露分页参数，组合筛选由 PDA 在完整授权列表上执行。
- 普通上架、临时借还、其他作业、库存和告警查询按当前登录默认仓库过滤。
- 工单拣选和工单归还上架额外按角色组织范围过滤：`ALL` 不过滤，`SELF` 限本组织，`ORG_TREE` 递归包含下级组织。
- `GET /api/v1/me` 返回的数据即 `DashboardData` 的当前实现字段集合。
- `OtherTask` 当前不返回 `status` 字段；请按 `tools[].completed` 与 `closed` 判断进度。
- 所有列表中的明细均为当前单据完整明细，数量按完整明细统计，不按当前页或本次读签数量计算。

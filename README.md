# PDA 服务端

基于 Express + MySQL 8 + Node.js 18+ 的 PDA 后端接口，按 `PDA服务端接口契约.md` 实现。

## 启动

```powershell
npm install
Copy-Item .env.example .env
# 修改 .env 中的数据库连接，并设置 SEED_PASSWORD 作为演示账号 pda_demo 的密码
npm run db:init
npm start
```

健康检查：

- 新客户端：`GET http://localhost:8080/health`，返回 `{ "success": true, "code": 200, "message": null, "data": true }`
- 旧接口：`GET http://localhost:8080/api/v1/health`

新客户端登录：`POST http://localhost:8080/login`，请求 `{ "username": "...", "password": "..." }`，返回 `{ "success": true, "code": 200, "message": "登录成功", "data": { "userName": "...", "userRole": "...", "token": "...", "expiresAt": "...", "menuPermissions": [...] } }`。Token 有效期为 10 分钟，`expiresAt` 为 ISO 8601 UTC 到期时间。旧 `/api/v1` 接口保持不变。

新客户端启动校验：`GET http://localhost:8080/user-info`，需要 `Authorization: Bearer <token>`，返回当前人员信息和菜单权限。新客户端接口不提供按钮级权限，菜单权限字段名为 `menuPermission`。

演示账号由 `db/seed-demo.sql` 创建，用户名为 `pda_demo`，工号为 `DEMO0001`，密码为初始化时 `.env` 中的 `SEED_PASSWORD`。修改密码需先运行 `npm run hash -- <新密码>`，将哈希写入 `SEED_PASSWORD` 后重新初始化空库。

另已创建可用登录账号：`admin` / `123456`，人员姓名为“系统管理员”，使用同一角色、组织和权限。

菜单权限演示账号：`zhangsan` / `123456`，人员姓名为“张三”，角色为“菜单演示角色”，只开放入库管理、工单拣选、临时借出、库存明细和超期告警菜单。

## 接口

所有业务接口以 `/api/v1` 为前缀，除 `health`、`auth/login` 外需要 `Authorization: Bearer <token>`。

- 认证：`POST auth/login`、`POST auth/logout`、`GET me`
- 公共：`GET health`、`GET locations/{code}?warehouse=`
- 上架：`GET putaway-orders`、`GET putaway-orders/{orderNo}`、`POST putaway-orders/confirm`
- 拣选：`GET picking-orders`、`GET picking-orders/{orderNo}`、`POST picking-orders/confirm`、`POST picking-orders/{orderNo}/close`
- 归还上架：`GET return-putaway-orders`、`GET return-putaway-orders/{orderNo}`、`POST return-putaway-orders/confirm`
- 临时借还：`GET temp/available-tools`、`GET/POST temp/borrow-orders`、`POST temp/borrow-orders/confirm`、`GET temp/return-orders`、`POST temp/return-orders/confirm`
- 其他作业：`GET other-picking-tasks`、`POST other-picking-tasks/confirm`、`GET other-putaway-tasks`、`POST other-putaway-tasks/confirm`
- 库存与告警：`GET inventory`、`PATCH inventory/{rfid}/condition`、`GET overdue-alerts`

列表接口统一支持 `page`（从 1 开始）和 `pageSize`（默认 100，最大 200），返回 `{ data: { items, page, pageSize, total } }`。

数据库表结构在 `db/schema.sql`，演示数据在 `db/seed-demo.sql`。脚本不会覆盖已有库，请在空白开发库上执行。

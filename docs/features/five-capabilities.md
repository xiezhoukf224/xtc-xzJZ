# 五项平台能力说明

本轮在 WebUI 1.5.0 中增加了主题云同步、插件错误闭环、通知中心、备份回滚和 GitHub Actions。下面按使用方式与接口说明。

## 1. 主题云同步与投稿

### 云端主题库

登录邮箱账号后，`AppContext` 会调用 `GET /api/user/themes` 拉取当前账号的主题，并与浏览器 `localStorage` 里的主题按 `id` 合并。同一 `id` 以 `updatedAt` 较新的版本为准。

- `PUT /api/user/themes`：保存单个主题，请求体 `{ "theme": { ... } }`。
- `POST /api/user/themes/sync`：批量上传本地独有的主题，请求体 `{ "themes": [...] }`，服务端按 `id` 去重。
- `DELETE /api/user/themes/:id`：删除云端主题。
- 每个账号最多 50 个主题；`id`、`base`、CSS 大小和 `@import` 都会在服务端再次校验。

未登录时主题仍然只保存在本地，不会上传。

### 从编辑器投稿

「我的 → 外观 → 界面主题 → 可视化编辑器」新增 **投稿到商店**：

1. 编辑器生成主题 JSON，并在前端检查简介至少 10 个字。
2. 通过 `POST /api/store/submissions?type=theme&filename=<id>.json` 上传，元数据放在 `x-jz-meta` 头里。
3. 用 Canvas 生成 800×450 的预览图，再上传到 `POST /api/store/submissions/:id/screenshots`。
4. 投稿进入现有商店审核队列，审核结果会发邮件、站内通知。

## 2. 插件错误闭环

`src/plugin-errors.js` 为每条错误计算指纹：

```text
sha256(pluginId + "\n" + message)
```

- 同一用户、同一指纹在 60 秒内重复上报时累加 `count`，不会反复新增记录。
- `GET /api/admin/plugin-errors` 返回 `errors` 明细和 `groups` 聚合；聚合里包含次数、受影响用户数、版本集合和最近 24 小时的每小时趋势。
- 同一插件 5 分钟内累计 20 次报错时，`src/plugin.js` 自动调用 `disable(id, { auto: true })`，并写入 `cfg.plugins.autoDisabled`。
- 自动停用会发站内通知；重新安装、手动启用或卸载插件会清除自动停用标记，版本更新后自动解除。
- 后台「插件错误」栏目展示聚合卡片、24 小时趋势条和原始堆栈。

## 3. 通知中心与邮件重试

### 站内通知

`src/notifications.js` 按用户保存通知，默认每个用户最多 100 条，同一个 `key` 在 1 小时内去重。

- `GET /api/user/notifications`：列表和未读数。
- `POST /api/user/notifications/read`：标记单条或全部已读。
- `GET/POST /api/user/notification-settings`：读取或保存 `webhookUrl`、`onebotKey`。

顶栏铃铛显示未读角标；面板里可以查看通知、全部标为已读、打开设置。OneBot 会话列表来自 `/api/chats/targets`。

### 外部推送

保存偏好后，新通知会异步推送：

- Webhook：JSON `POST`，8 秒超时；
- OneBot：通过现有聊天发送文本。

推送失败只写日志，不影响站内通知本身。

### 审核邮件重试

`src/mail-queue.js` 把发送失败的审核邮件写入 `mail-queue.json`，按指数退避重试，最多 5 次。服务启动后会补发一轮，之后每分钟轮询。

- `GET /api/admin/mail-queue`：查看队列。
- `POST /api/admin/mail-queue/retry`：立即重试。

## 4. 备份与回滚

`src/backup.js` 在数据目录的 `backups/` 下创建快照，包含：

- `config.json`、`users.json`、`announcements.json`
- `plugin-errors.json`、`notifications.json`、`user-themes.json`、`mail-queue.json`
- `smtp-pass.txt`、`instance-secret.txt`
- `store/`、`plugins/`、`avatars/`

默认保留最近 20 份。

后台「备份与回滚」支持：

- `GET /api/admin/backups`：列表；
- `POST /api/admin/backups`：立即创建；
- `POST /api/admin/backups/:id/restore`：恢复，请求体必须带 `{ "confirm": "<完整备份 id>" }`；
- `DELETE /api/admin/backups/:id`：删除。

恢复前会自动创建一份「恢复前自动快照」，然后覆盖数据并尽量热加载配置。应用升级 `/api/update/apply` 前也会自动创建「升级前自动快照」。

> 恢复会覆盖当前数据，属于不可逆操作。确认字符串必须和备份 id 完全一致。

## 5. GitHub Actions

`.github/workflows/ci.yml` 在以下时机运行：

- push 到 `webui` 分支；
- 针对 `webui` 的 Pull Request；
- 推送 `v*` 标签。

测试任务会执行：

```text
npm ci
find src -name '*.js' -exec node --check
npm test
npm ci --prefix frontend
npm run typecheck:webui
npm run test:webui
npm run build:webui
```

标签任务在测试通过后重新构建前端，把 `src/webui.html` 和 `src/assets` 打包为 `dist/jzclient-webui-<tag>.tar.gz`，用 `softprops/action-gh-release` 发布到 GitHub Release。

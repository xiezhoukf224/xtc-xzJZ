# 后端注释存档

源码注释已从 `src/` 与 `bin/` 删除，按文件归档如下。

| 文件 | 移入文档的注释 |
| --- | ---: |
| [`bin/daemon.js`](./bin-daemon.js.md) | 19 |
| [`bin/webui.js`](./bin-webui.js.md) | 1 |
| [`src/accounts.js`](./src-accounts.js.md) | 13 |
| [`src/admin.html`](./src-admin.html.md) | 7 |
| [`src/ai-trigger.js`](./src-ai-trigger.js.md) | 86 |
| [`src/ai.js`](./src-ai.js.md) | 64 |
| [`src/api.js`](./src-api.js.md) | 142 |
| [`src/bili-bot.js`](./src-bili-bot.js.md) | 20 |
| [`src/bili-comment.js`](./src-bili-comment.js.md) | 88 |
| [`src/bili-search.js`](./src-bili-search.js.md) | 29 |
| [`src/bilibili.js`](./src-bilibili.js.md) | 44 |
| [`src/canvas.js`](./src-canvas.js.md) | 63 |
| [`src/chat-targets.js`](./src-chat-targets.js.md) | 20 |
| [`src/cli.js`](./src-cli.js.md) | 29 |
| [`src/crypto.js`](./src-crypto.js.md) | 16 |
| [`src/device.js`](./src-device.js.md) | 99 |
| [`src/favicon.js`](./src-favicon.js.md) | 35 |
| [`src/ffbin.js`](./src-ffbin.js.md) | 12 |
| [`src/guard-area.js`](./src-guard-area.js.md) | 3 |
| [`src/guard-snapshot.js`](./src-guard-snapshot.js.md) | 4 |
| [`src/headless.js`](./src-headless.js.md) | 41 |
| [`src/im-early-messages.js`](./src-im-early-messages.js.md) | 2 |
| [`src/im-message-freshness.js`](./src-im-message-freshness.js.md) | 5 |
| [`src/im.js`](./src-im.js.md) | 87 |
| [`src/image.js`](./src-image.js.md) | 42 |
| [`src/link-presets.js`](./src-link-presets.js.md) | 67 |
| [`src/logger.js`](./src-logger.js.md) | 32 |
| [`src/mask.js`](./src-mask.js.md) | 8 |
| [`src/message.js`](./src-message.js.md) | 44 |
| [`src/onebot.js`](./src-onebot.js.md) | 139 |
| [`src/place-search.js`](./src-place-search.js.md) | 5 |
| [`src/plugin-errors.js`](./src-plugin-errors.js.md) | 4 |
| [`src/plugin.js`](./src-plugin.js.md) | 140 |
| [`src/png.js`](./src-png.js.md) | 47 |
| [`src/site.config.js`](./src-site.config.js.md) | 8 |
| [`src/site.js`](./src-site.js.md) | 1 |
| [`src/socks.js`](./src-socks.js.md) | 14 |
| [`src/sso.js`](./src-sso.js.md) | 49 |
| [`src/store.js`](./src-store.js.md) | 28 |
| [`src/tenants.js`](./src-tenants.js.md) | 4 |
| [`src/ttf.js`](./src-ttf.js.md) | 44 |
| [`src/upload.js`](./src-upload.js.md) | 62 |
| [`src/videocall.js`](./src-videocall.js.md) | 82 |
| [`src/vision.js`](./src-vision.js.md) | 39 |
| [`src/watch-ids.js`](./src-watch-ids.js.md) | 5 |
| [`src/watch-status-selection.js`](./src-watch-status-selection.js.md) | 5 |
| [`src/webui.html`](./src-webui.html.md) | 1 |
| [`src/webui.js`](./src-webui.js.md) | 680 |
| [`src/zip.js`](./src-zip.js.md) | 38 |

## 新增模块

以下模块在注释清理后加入，行为说明集中写在功能文档里：

- [`src/user-themes.js`](../../features/five-capabilities.md#1-主题云同步与投稿)
- [`src/notifications.js`](../../features/five-capabilities.md#3-通知中心与邮件重试)
- [`src/mail-queue.js`](../../features/five-capabilities.md#审核邮件重试)
- [`src/backup.js`](../../features/five-capabilities.md#4-备份与回滚)
- [`src/plugin-errors.js`](../../features/five-capabilities.md#2-插件错误闭环)
- [`src/plugin.js`](../../features/five-capabilities.md#2-插件错误闭环)

<h1 align="center">JZClientForNode WebUI</h1>

<p align="center">
  <img src="src/assets/icon.png" width="96" alt="项目图标">
</p>

<p align="center">
  电话手表家长端的 React WebUI · <b>仅前台</b> · <b>本地部署</b><br>
  不连作者的服务器，不含后端代码、邮箱登录、账号数据库或任何访问令牌。
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-19-149eca?style=flat-square&logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/License-GPL--3.0-blue?style=flat-square&logo=gnu&logoColor=white" alt="GPL-3.0">
</p>

> 这是从本地部署版提取的**纯前台**项目。它需要配合你自己电脑上的 JZClientForNode 后端使用；没有后端就没有手表数据。仓库里没有任何真实账号、聊天记录、令牌或服务器配置。

## 这个版本是什么

- React 19 + TypeScript + Material Design 3 的 WebUI 源码。
- **已移除网页面板的邮箱注册/登录**、管理员欢迎弹窗、面板账号入口和后台快捷入口。
- 保留小天才家长账号登录：在「家长账号」里用手机号/密码或短信验证码登录，读取**你自己的**手表数据。
- 所有 API 都是相对路径 `/api/...`，只请求当前打开页面的本机后端，不会请求作者的线上域名。
- 默认适合 `127.0.0.1` 本地使用，不内置假数据。

## 分支说明

- `main`：完整项目（后端 + 前台），本机后端从这里获取。
- `webui`：仅前台版本（当前分支），不含后端代码、邮箱登录和管理后台。

## 它不是什么

- 不是双击就能用的静态网页：没有本机后端就没有手表数据。
- 不是作者的托管服务：前端不包含线上地址、访问令牌、账号或公告后台。
- 不包含 Agora RTC SDK：视频通话需要自行放入官方 SDK，其余功能不受影响。

## 快速开始

### 1. 准备本机后端

后端在同一个仓库的 `main` 分支：

```bash
git clone -b main https://github.com/xiezhoukf224/xtc-xzJZ.git JZClientForNode
cd JZClientForNode
node bin/webui.js --host 127.0.0.1 --port 8787
```

启动后终端会打印本机地址和访问令牌：

```text
WebUI 已启动：http://127.0.0.1:8787
访问令牌：jz_xxx
```

### 2. 构建本前端

```bash
git clone -b webui https://github.com/xiezhoukf224/xtc-xzJZ.git JZClientForNode-webui
cd JZClientForNode-webui/frontend
npm install
npm run build
```

构建会更新：

- `src/webui.html`
- `src/assets/app.<hash>.js`
- `src/assets/app.<hash>.css`

把 `src/webui.html` 覆盖到本机后端的 `src/webui.html`，把新的 `app.<hash>.js` / `app.<hash>.css` 放进后端的 `src/assets/`，然后重启后端。后端的图标、表情、`call-ui.js` 等静态文件本来就有，不需要整目录覆盖。

也可以不复制，直接用开发模式（先保证本机后端 8787 已启动）：

```bash
cd JZClientForNode-webui/frontend
npm install
npm run dev
```

Windows PowerShell 设置后端地址：

```powershell
$env:JZ_BACKEND = 'http://127.0.0.1:8787'
npm run dev
```

### 3. 打开页面

浏览器访问后端打印的地址：

```text
http://127.0.0.1:8787/
```

如果页面显示「连接本地服务」，点 **一键获取令牌**，前端会从本机后端取得令牌并自动登录。这个按钮只在本机直接打开时有效；通过域名、反向代理或隧道访问时，仍需手动使用终端打印的令牌地址：

```text
http://127.0.0.1:8787/?token=粘贴终端里的访问令牌
```

> 一键获取令牌（登录页和登录后的「访问令牌」）需要 `main` 分支最新后端（包含 `/api/auth/local-token` 与 `/api/auth/token`）；旧后端会提示接口不存在。

令牌只用于你本机的后端，会写入 HttpOnly Cookie；之后正常打开 `http://127.0.0.1:8787/` 即可，不会再出现邮箱登录页。

登录后还可以在 **我的 → 访问令牌** 里再次一键获取同一个令牌，用来填到插件或脚本的授权配置里。这个入口要求使用面板访问令牌登录，或在本机直接打开；邮箱账号从远端登录时不会返回部署令牌。

如果页面显示「连接本地服务」，且一键获取失败，说明前端没连上本机后端、访问地址不是本机，或令牌地址不对。

### 4. 登录小天才家长账号

进入页面后，在「家长账号」里用手机号/密码或短信验证码登录。这个账号是你自己的，数据来自你自己的手表，不经过作者的服务器。

## 界面预览

本机后端刚启动、尚未登录家长账号时的界面（没有邮箱登录入口）：

![本地界面](docs/preview.png)

## 功能

| 模块 | 能力 |
| --- | --- |
| 连接 | 本机一键获取令牌、`?token=` 地址登录、登录后在「我的 → 访问令牌」复制令牌、断开/重连提示 |
| 主页与设备 | 仪表盘、设备概览、在线状态、电量、宝贝资料 |
| 定位与安全 | 实时位置、历史轨迹、安全区域、丢表模式 |
| 社交 | 通讯录、好友列表、好友详情、加好友、聊天 |
| 聊天 | 文本、表情、颜文字、位置、链接、图片、语音、视频 |
| 设备设置 | 音量、短信同步、定时开关机、睡眠模式、上课禁用、省电、Wi-Fi、闹钟 |
| 健康与管控 | 健康数据、运动数据、应用管理、使用时长、聊天管控、隐私项 |
| 增强能力 | 插件系统、OneBot v11、AI 自动回复、模型列表拉取、B 站点播、实时日志 |
| 界面 | 响应式布局、浅色/深色主题、自定义主题（JSON 导入）、手机与桌面适配 |

自定义主题的完整格式、CSS 变量清单、示例和调试方法见 [docs/themes.md](docs/themes.md)。主题只保存在当前浏览器，不会上传服务器。

## 目录结构

```text
.
├── frontend/              # React 源码、构建脚本、类型检查与 UI 测试
│   ├── src/
│   ├── checks/
│   ├── build.mjs
│   ├── index.html
│   └── package.json
├── src/
│   ├── webui.html         # 构建后的页面外壳
│   └── assets/            # 图标、表情、通话浮层、构建产物
├── docs/
│   ├── preview.png
│   └── themes.md          # 主题开发指南
├── README.md
└── LICENSE
```

## 开发命令

```bash
cd frontend
npm install
npm run dev        # Vite 开发服务器，/api 代理到 JZ_BACKEND
npm run typecheck  # TypeScript 检查
npm run build      # 生成 src/webui.html 与 src/assets/app.<hash>.*
npm test           # UI/交互检查
```

`vite.config.ts` 中的 `JZ_BACKEND` 默认是 `http://127.0.0.1:8787`，可以改成你自己的本机后端端口。

## 安全与隐私

- 仓库不包含 `users.json`、`config.json`、访问令牌、SMTP/AI 密钥、真实账号或聊天记录。
- 前端只请求相对路径 `/api/...`，不会向作者的域名发请求。
- 后端默认绑定 `127.0.0.1`；不要把带令牌的地址发给别人。
- 如果要在局域网或公网使用，请自行加反向代理、HTTPS 和访问控制。

## 视频通话

`src/assets/agora-rtc.js` 是占位文件。Agora RTC SDK 不随本仓库分发，版权归 Agora 所有；需要视频通话时，请从 Agora 官方获取 Web SDK 并替换该文件。未替换时其他功能正常，尝试通话会提示「Agora SDK 未加载」。

## 署名与许可

- 原项目：JZClientForNode，原作者 laolibuhuifei，现维护者 xiezhou。
- 许可证：GPL-3.0，见 [LICENSE](LICENSE)。
- 页脚署名：`BY:laolibuhuifei-xiezhou`。

## 免责声明

本项目仅用于个人账号的自动化管理与技术学习。请勿用于未授权的账号、设备或任何违法用途。本项目与任何品牌、公司无隶属关系。

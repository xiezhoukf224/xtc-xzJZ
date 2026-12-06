# JZClientForNode WebUI 主题开发指南

> 适用于 WebUI 1.3.8 及以上版本。  
> 主题是一个 **JSON 文件**，只影响界面颜色和样式，不会执行 JavaScript。登录邮箱账号后，主题库会同步到云端，也可以直接从编辑器投稿到商店。

---

## 1. 主题能做什么

WebUI 的颜色、卡片、按钮、边框、阴影等，最终都由一组 CSS 变量控制。主题可以：

- 覆盖整套浅色 / 深色配色；
- 单独修改主色、背景、卡片、文字、边框、错误色等；
- 在变量之外追加自己的 CSS，例如渐变背景、圆角、字体间距；
- 在「外观 → 自定义主题」里导入、启用、切换和删除；
- 登录邮箱账号后自动同步到云端，换设备登录同一账号即可取回；
- 在可视化编辑器里直接投稿到商店；
- 刷新页面、关闭浏览器后继续生效（本地仍保存在 `localStorage`）。

主题不能：

- 执行 JavaScript；
- 修改后端数据或上传文件；
- 替换页面结构或 HTML。

---

## 2. 30 秒快速开始

1. 打开 WebUI，进入 **我的 → 外观 → 界面主题**。
2. 点击 **下载示例**，得到 `jz-theme-example.json`。
3. 用任意文本编辑器修改 `id`、`name`、`base` 和 `variables` 里的颜色。
4. 回到「外观」，点击 **导入主题**，选择这个 JSON。
5. 导入成功后会自动启用；在「自定义主题」列表里可以随时切换或删除。

> 主题 `id` 必须唯一。再次导入同一个 `id` 会覆盖旧版本，而不是新增一份。

---

## 3. 文件格式

主题文件是一个 UTF-8 编码的 `.json` 对象。

### 3.1 顶层字段

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 是 | 主题唯一标识，2–48 个字符，只能包含字母、数字、点 `.`、下划线 `_`、短横线 `-`，必须以字母或数字开头。导入时会转成小写。 |
| `name` | string | 是 | 显示名称，最多 60 个字符。 |
| `base` | `"light"` / `"dark"` | 是 | 主题的基础模式。决定 `data-theme` 的值，也决定 `color-scheme` 和默认变量。 |
| `variables` | object | 二选一 | CSS 变量键值对。键必须以 `--` 开头。最多 100 项。 |
| `css` | string | 二选一 | 追加 CSS，最多 512 KB。允许外部 URL；仍禁止 `@import`。`variables` 和 `css` 至少提供一个。 |
| `author` | string | 否 | 作者名，最多 60 个字符；不填显示「未署名」。 |
| `version` | string | 否 | 版本号，最多 20 个字符；不填显示 `1.0.0`。 |
| `description` | string | 否 | 一句话说明，最多 200 个字符。 |
| `themeColor` | string | 否 | 浏览器地址栏 / 移动端状态栏使用的颜色，例如 `#071018`。不填则按 `base` 使用默认值。 |
| `preview` | object | 否 | 主题列表里的预览色，见 3.4。 |

### 3.2 `variables`

`variables` 是最简单的写法。应用会自动生成下面这段 CSS：

```css
:root[data-custom-theme="你的-id"] {
  --md-primary: #7cc4ff;
  --md-surface: #071018;
  /* ... */
}
```

因此变量只会在这个主题启用时生效，不会污染内置浅色 / 深色主题。

示例：

```json
{
  "variables": {
    "--md-primary": "#7cc4ff",
    "--md-on-primary": "#04131f",
    "--md-surface": "#071018",
    "--md-on-surface": "#eaf6ff"
  }
}
```

变量名不合法、值为空、超过 100 项都会导致导入失败，并显示具体原因。

### 3.3 `css`

需要更复杂的样式时使用 `css`。它会被原样追加到 `<style id="jz-custom-theme">` 里，位置在应用自身样式之后。

推荐始终带上主题作用域：

```css
:root[data-custom-theme="my-theme"] {
  --md-primary: #7cc4ff;
}

:root[data-custom-theme="my-theme"] body {
  background-image: radial-gradient(circle at 20% 0%, rgba(124, 196, 255, .18), transparent 45%);
  background-attachment: fixed;
}

:root[data-custom-theme="my-theme"] .card {
  backdrop-filter: blur(24px);
}
```

也可以同时使用 `variables` 和 `css`：`variables` 会先生成变量声明，`css` 追加在后面。

### 3.4 `preview`

`preview` 只影响「自定义主题」列表里的小色块，不影响实际界面。四个字段都可选：

```json
{
  "preview": {
    "background": "#071018",
    "surface": "#0d1b28",
    "primary": "#7cc4ff",
    "text": "#eaf6ff"
  }
}
```

### 3.5 大小与数量限制

| 项目 | 限制 |
| --- | --- |
| JSON 文件 | 1 MB |
| `css` | 512 KB |
| `variables` | 100 项 |
| 单个变量值 | 500 字符 |
| `id` | 2–48 字符 |
| `name` / `author` | 60 字符 |
| `description` | 200 字符 |

超过限制时导入会被拒绝，不会写入浏览器存储。

> 商店投稿会再做一次服务端校验：只接受 UTF-8 JSON，`css` 仍禁止 `@import`；外部图片和字体 URL 允许使用。

---

## 4. 最小示例

保存为 `my-theme.json`，在「外观」里导入即可：

```json
{
  "id": "my-theme",
  "name": "我的主题",
  "author": "你的名字",
  "version": "1.0.0",
  "description": "一个最小的深色主题。",
  "base": "dark",
  "themeColor": "#071018",
  "preview": {
    "background": "#071018",
    "surface": "#0d1b28",
    "primary": "#7cc4ff",
    "text": "#eaf6ff"
  },
  "variables": {
    "--md-primary": "#7cc4ff",
    "--md-on-primary": "#04131f",
    "--md-primary-container": "rgba(124, 196, 255, .16)",
    "--md-on-primary-container": "#d9f0ff",
    "--md-surface": "#071018",
    "--md-container": "rgba(124, 196, 255, .08)",
    "--md-container-low": "rgba(13, 27, 40, .72)",
    "--md-container-high": "rgba(124, 196, 255, .14)",
    "--md-on-surface": "#eaf6ff",
    "--md-on-surface-variant": "#9db8cc",
    "--md-outline": "rgba(124, 196, 255, .22)",
    "--md-outline-variant": "rgba(124, 196, 255, .12)",
    "--md-secondary-container": "rgba(124, 196, 255, .10)",
    "--md-on-secondary-container": "#cfeaff",
    "--md-error": "#ff8f9b",
    "--md-error-container": "#3a1d22",
    "--md-on-error-container": "#ffb3bb"
  }
}
```

---

## 5. 完整示例：海洋蓝

这个例子演示变量 + 额外 CSS + 渐变背景。导入后如果觉得某块看不清，优先检查文字色和背景色的对比度。

```json
{
  "id": "ocean-blue",
  "name": "海洋蓝",
  "author": "JZ WebUI",
  "version": "1.0.0",
  "description": "深蓝底、浅蓝主色的玻璃质感主题。",
  "base": "dark",
  "themeColor": "#06111d",
  "preview": {
    "background": "#06111d",
    "surface": "#0a1c2e",
    "primary": "#7cc4ff",
    "text": "#eaf6ff"
  },
  "variables": {
    "--md-primary": "#7cc4ff",
    "--md-on-primary": "#04131f",
    "--md-primary-container": "rgba(124, 196, 255, .16)",
    "--md-on-primary-container": "#d9f0ff",
    "--md-surface": "#06111d",
    "--md-container": "rgba(124, 196, 255, .08)",
    "--md-container-low": "rgba(10, 28, 46, .72)",
    "--md-container-high": "rgba(124, 196, 255, .14)",
    "--md-on-surface": "#eaf6ff",
    "--md-on-surface-variant": "#9db8cc",
    "--md-outline": "rgba(124, 196, 255, .22)",
    "--md-outline-variant": "rgba(124, 196, 255, .12)",
    "--md-secondary-container": "rgba(124, 196, 255, .10)",
    "--md-on-secondary-container": "#cfeaff",
    "--md-warning-container": "#3a2f18",
    "--md-on-warning-container": "#e8c98a",
    "--md-error": "#ff8f9b",
    "--md-error-container": "#3a1d22",
    "--md-on-error-container": "#ffb3bb"
  },
  "css": ":root[data-custom-theme=\"ocean-blue\"] body { background-image: radial-gradient(circle at 15% 0%, rgba(124, 196, 255, .18), transparent 42%), radial-gradient(circle at 90% 15%, rgba(75, 132, 255, .12), transparent 40%); background-attachment: fixed; }\n:root[data-custom-theme=\"ocean-blue\"] .card { backdrop-filter: blur(26px); }\n:root[data-custom-theme=\"ocean-blue\"] ::selection { background: rgba(124, 196, 255, .28); color: #eaf6ff; }"
}
```

---

## 6. CSS 变量完整清单

主题最终覆盖的是 CSS 变量。优先改 `--md-*` 角色变量；语义别名会自动跟着变。

### 6.1 Material 角色变量

| 变量 | 浅色默认 | 深色默认 | 主要用途 |
| --- | --- | --- | --- |
| `--md-primary` | `#0b0b0d` | `#ffffff` | 主色、按钮、强调、焦点环 |
| `--md-on-primary` | `#ffffff` | `#0b0b0d` | 主色上的文字/图标 |
| `--md-primary-container` | `rgba(0,0,0,.07)` | `rgba(255,255,255,.12)` | 主色容器、选中态 |
| `--md-on-primary-container` | `#0b0b0d` | `#ffffff` | 主色容器上的文字 |
| `--md-surface` | `#f4f4f6` | `#050507` | 页面底色 |
| `--md-container` | `rgba(0,0,0,.05)` | `rgba(255,255,255,.06)` | 普通容器 |
| `--md-container-low` | `rgba(255,255,255,.62)` | `rgba(22,22,27,.62)` | 卡片、低层容器 |
| `--md-container-high` | `rgba(0,0,0,.08)` | `rgba(255,255,255,.10)` | 高层容器、次级按钮 |
| `--md-on-surface` | `#0b0b0d` | `#f7f7f9` | 页面主文字 |
| `--md-on-surface-variant` | `#6e6e76` | `#a2a2ac` | 次要文字、说明 |
| `--md-outline` | `rgba(0,0,0,.10)` | `rgba(255,255,255,.12)` | 边框、分割线 |
| `--md-outline-variant` | `rgba(0,0,0,.06)` | `rgba(255,255,255,.07)` | 更弱的边框 |
| `--md-secondary-container` | `rgba(0,0,0,.06)` | `rgba(255,255,255,.08)` | 次级容器、标签 |
| `--md-on-secondary-container` | `#2a2a2e` | `#cfcfd6` | 次级容器上的文字 |
| `--md-warning-container` | `#f3e6c8` | `#3a2f18` | 警告容器 |
| `--md-on-warning-container` | `#6b4a08` | `#e8c98a` | 警告容器上的文字 |
| `--md-error` | `#b3253a` | `#ff7f8c` | 错误、危险操作 |
| `--md-error-container` | `#f7dfe2` | `#3a1d22` | 错误容器 |
| `--md-on-error-container` | `#7d1b28` | `#ffb3bb` | 错误容器上的文字 |

### 6.2 语义别名

这些变量在应用里大量使用。它们默认引用上面的角色变量，所以通常只需要改角色变量。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `--background` | `var(--md-surface)` | 页面背景 |
| `--foreground` | `var(--md-on-surface)` | 主文字 |
| `--card` | `var(--md-container-low)` | 卡片背景 |
| `--surface` | `var(--md-container)` | 表面/容器 |
| `--muted` | `var(--md-container)` | 弱背景 |
| `--muted-foreground` | `var(--md-on-surface-variant)` | 弱文字 |
| `--primary` | `var(--md-primary)` | 主色 |
| `--primary-foreground` | `var(--md-on-primary)` | 主色上的文字 |
| `--secondary` | `var(--md-container-high)` | 次级背景 |
| `--border` | `var(--md-outline)` | 边框 |
| `--ring` | `var(--md-primary)` | 焦点环 |
| `--danger` | `var(--md-error)` | 危险色 |
| `--success` | `var(--md-on-secondary-container)` | 成功状态文字 |
| `--warning` | `var(--md-on-warning-container)` | 警告状态文字 |
| `--meter-fill` | `var(--md-primary)` | 进度/电量填充 |
| `--shadow` | 浅色 `0 8px 24px #20243d12, 0 2px 6px #20243d08`；深色 `0 24px 60px rgba(0, 0, 0, .55)` | 阴影 |
| `--radius` | `16px` | 通用圆角 |

> `--success` 和 `--warning` 目前直接引用的是文字/容器色。如果你的主题需要明显的绿色或橙色，可以在 `variables` 里直接覆盖 `--success` / `--warning`，而不是只改 `--md-secondary-container`。
>
> `--jz-font` 是字体系统使用的变量，和主题颜色无关。字体请在「外观 → 自定义字体」里导入；主题里不建议覆盖它，避免和字体设置互相打架。

### 6.3 变量的继承关系

应用的颜色链大致是：

```text
--md-surface
   └── --background / --card / --surface / --muted
--md-on-surface
   └── --foreground
--md-primary
   └── --primary / --ring / --meter-fill
--md-outline
   └── --border
```

因此：

- 只改 `--md-surface`，页面背景、卡片底色等会一起变化；
- 只改 `--background`，只影响直接使用 `--background` 的地方，卡片不一定跟着变；
- 想让整套配色统一，优先改 `--md-*` 角色变量；
- 想只改某一个组件，再用 `css` 写组件选择器。

---

## 7. 选择器、优先级与注入顺序

主题启用时，应用会做三件事：

1. 把 `<html data-theme="...">` 设为 `base` 的值（`light` 或 `dark`）；
2. 给 `<html>` 加上 `data-custom-theme="你的-id"`；
3. 在 `<head>` 末尾注入 `<style id="jz-custom-theme">`，内容就是主题 CSS。

内置深色主题的变量选择器是：

```css
:root[data-theme="dark"] { ... }
```

它的优先级是 `(0, 2, 0)`。你的主题选择器也应该是同样的强度或更高：

```css
/* 推荐：和内置主题同级，并且后注入，能稳定覆盖 */
:root[data-custom-theme="my-theme"] { ... }

/* 也可以：html 标签 + 属性 */
html[data-custom-theme="my-theme"] { ... }

/* 不推荐单独使用 :root，优先级低于深色主题的 :root[data-theme=dark] */
:root { ... }
```

如果某个值始终不生效，按这个顺序检查：

1. 选择器是否写成了 `:root[data-custom-theme="你的-id"]`；
2. `id` 是否和 JSON 里的完全一致（导入时会转小写）；
3. 是否被更具体的选择器或 `!important` 覆盖；
4. 变量名是否拼错（CSS 变量拼错不会报错，只会静默失效）。

尽量避免 `!important`。主题应该通过变量和合理的选择器工作，而不是和组件样式打架。

---

## 8. 开发与调试

### 8.1 在浏览器里确认当前主题

打开开发者工具（F12），在 Console 里执行：

```js
document.documentElement.dataset.theme
// "light" 或 "dark"

document.documentElement.dataset.customTheme
// 当前自定义主题 id；使用内置主题时为 undefined

document.getElementById('jz-custom-theme')?.textContent
// 当前注入的主题 CSS
```

### 8.2 查看某个变量最终值

```js
getComputedStyle(document.documentElement).getPropertyValue('--md-surface')
```

如果这里是你设置的值，但界面没变，说明对应组件没有使用这个变量，或者被组件自己的颜色覆盖了。

### 8.3 修改后如何预览

- 重新导入同一个 `id` 的 JSON，会覆盖旧主题并立即重新注入；
- 改完不需要重启后端，也不需要刷新页面；
- 如果改了 `id`，会新增一个主题，旧主题仍然保留，需要手动删除。

### 8.4 常见问题

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| 导入提示「至少提供 variables 或 css 其中一项」 | 两个字段都为空 | 至少写一个变量或一段 CSS |
| 导入提示 `id` 不合法 | 用了中文、空格、引号或长度不对 | 用字母/数字开头，只保留 `.` `_` `-` |
| 颜色完全没变化 | 选择器优先级不够 | 用 `:root[data-custom-theme="id"]` |
| 只有部分组件变色 | 组件用了固定色或更具体的选择器 | 用 `css` 针对组件补规则 |
| 文字看不清 | 文字色和背景色对比度不足 | 同时调整 `--md-on-surface` 和 `--md-surface` |
| 主题列表里有，但刷新后没了 | 浏览器禁用了 localStorage / 清了站点数据 | 重新导入；主题文件本身要保留 |
| 导入后页面闪一下默认色 | 首屏脚本尚未执行完 | 正常现象；主题会在 React 挂载后立即应用 |

---

## 9. 安装、切换、删除与备份

### 安装

「我的 → 外观 → 界面主题 → 导入主题」，选择 `.json` 文件。导入成功会自动启用。

### 切换

- 点「深色 / 浅色」切回内置主题；
- 点自定义主题卡片上的「应用」切换到该主题；
- 顶部右侧的主题按钮会在当前基础模式的深/浅之间切换；如果当前是自定义主题，会切回对应的内置主题。

### 删除

点主题卡片右侧的删除按钮。删除只移除当前浏览器里的主题记录，你电脑上的 JSON 文件不会被删除。

### 云端同步与迁移

登录邮箱账号后，自定义主题会自动同步到当前账号的云端主题库：

- 每个账号最多保存 50 个主题；
- 本地主题和云端主题按 `id` 合并；同一 `id` 以较新的版本为准；
- 在任意设备登录同一账号，会拉取云端主题并合并到本地；
- 删除主题会同时删除本地和云端记录；
- 未登录时仍只保存在当前浏览器的 `localStorage`，不会上传。

如果另一台设备长期离线并保留旧主题，重新联网后可能把旧版本同步回来；遇到这种情况，在最新设备上重新删除即可。

---

## 10. 设计与可访问性

主题是界面的一部分，不只是“换个颜色”。建议至少检查：

- **对比度**：正文文字和背景达到 4.5:1 左右；大字号标题可以略低，但不要低到看不清。
- **焦点环**：键盘 Tab 到按钮/输入框时，`--ring` 仍然明显。
- **状态色**：错误、警告、成功不要只靠颜色区分，图标和文字也要能看懂。
- **禁用态**：禁用按钮的文字仍然可读，不要和背景融在一起。
- **透明卡片**：`--md-container-low` 带透明度时，注意背景图/渐变是否让文字失去对比。
- **移动端**：在窄屏下检查顶部栏、底部导航、弹窗和输入框。
- **浅色/深色**：如果主题基于 `dark`，仍建议在浅色模式下看一眼，确认没有硬编码的深色文字。

---

## 11. 发布与分享

一个可分享的主题至少包含：

```text
my-theme.json
```

建议再附：

- 一张预览图（桌面或手机截图）；
- 作者名和版本号；
- 使用说明（基于 light 还是 dark、是否依赖背景图）；
- 许可证（如果希望别人二次修改）。

文件命名建议使用主题 `id`：

```text
ocean-blue.json
```

版本号建议遵循语义化版本：

- `1.0.0`：首次发布；
- `1.0.1`：只修颜色/对比度；
- `1.1.0`：增加新的组件样式；
- `2.0.0`：不兼容的大改。

欢迎把主题文件、预览图和说明提交到仓库的 Issue / Pull Request。是否收录到官方示例由维护者决定；不收录也不影响你本地导入使用。

### 11.1 投稿到 WebUI 商店

在「我的 → 外观 → 界面主题 → 可视化编辑器」里调好颜色后，点击 **投稿到商店** 即可。编辑器会：

1. 生成主题 JSON 并校验 `id`、`base`、CSS 和 `@import`；
2. 用当前配色生成一张 800×450 的预览图；
3. 把主题和预览图提交到商店审核队列。

也可以从 **商店 → 主题 → 投稿** 手动上传 JSON，填写名称、简介和分类。简介至少 10 个字；投稿会上传到服务器，由管理员审核，通过后发布到公开的 `jz-store` 仓库，并在所有实例的商店里出现。

- 服务器会重新校验 JSON、大小和 `@import`；外部 URL 允许使用；
- 拒绝时会给出原因，作者可在 **我的投稿** 里看到；
- 新版本仍需重新审核，审核通过后替换商店里的旧版本；
- 下架只会从商店隐藏，不会卸载已经安装到你浏览器里的主题。

---

## 12. 兼容性与升级

- `data-custom-theme`、`--md-*` 角色变量和主要语义别名是主题的稳定接口。
- 具体组件的 class 名称可能随版本调整。尽量优先使用变量；必须写组件 CSS 时，升级后请重新检查。
- 主题的 `version` 只用于展示和沟通，不会自动阻止加载。
- WebUI 升级后如果出现局部颜色异常，先在开发者工具里确认变量是否还在、选择器是否还匹配。

---

## 13. 安全边界

- 主题是 CSS，不是 JavaScript。应用通过 `style.textContent` 注入，不会把主题内容当 HTML 执行。
- `css` 里可以使用 `url(...)` 等 CSS 特性，它们可能让浏览器请求外部资源（包括泄露 IP、加载远程图片）。只导入你信任的主题。
- 未登录时主题只保存在本地；登录且启用云端同步后，主题会写入当前账号的云端主题库；投稿时会提交到商店审核队列。
- 不要在主题里放 API Key、密码、令牌或任何隐私信息；投稿内容会公开。
- 如果未来支持从网络安装主题，仍应只安装可信来源的文件。

---

## 14. 提交前检查清单

- [ ] `id` 唯一、只含允许字符、长度 2–48；
- [ ] `base` 是 `light` 或 `dark`；
- [ ] `variables` 的键都以 `--` 开头，值不为空；
- [ ] 至少提供 `variables` 或 `css`；
- [ ] JSON 能被正常解析，文件小于 1 MB；
- [ ] 在浅色/深色基础模式下都检查过主要页面；
- [ ] 正文、按钮、输入框、弹窗、错误提示都看得清；
- [ ] 键盘焦点环可见；
- [ ] 移动端窄屏没有溢出；
- [ ] 保留了原始 JSON 文件作为备份。

---

## 15. 参考

- 仓库：<https://github.com/xiezhoukf224/xtc-xzJZ>
- 仅前台分支：<https://github.com/xiezhoukf224/xtc-xzJZ/tree/webui>
- 本文档：<https://github.com/xiezhoukf224/xtc-xzJZ/blob/webui/docs/themes.md>

如果文档和实际界面不一致，以当前版本的「外观 → 自定义主题」和源码中的 `frontend/src/material-theme.css` 为准。

# dsh-env-manager — 环境管理插件

在 DeepSeek Harness 对话过程中查询、修改、跳转各个环境。环境分两种类型：

- **应用 / 系统**（默认）：每个环境包含
  - **业务面**（必须）与 **管理面**（必须）：各自的访问地址 + **Web 登录账号 / 密码** + **后端账号 / 密码**
  - **租户面**（可选）：地址 + Web 登录账号 / 密码 + 后端账号 / 密码；未配置地址时不展示
- **服务器**：没有业务面的单独主机（DNS、跳板机、备份机等），只需 **主机地址**（IP / 域名，可带端口），可选端口、登录方式（SSH / 远程桌面 / Web 控制台 / 其他）、Web 控制台地址、服务说明，以及一组 **系统账号 / 密码**（账号默认 `root`）；面板可一键复制登录命令（`ssh root@192.168.1.53 -p 2222`、`mstsc /v:10.0.0.1`）

两种类型都有 **版本**与**版本历史**（版本号变更时自动记录旧版本与变更说明）、标签、备注，并可在编辑时互相切换类型。

密码不会出现在配置或对话历史中：它们保存在 DSH 凭据存储（`credentials`），只有显式「显示 / 复制」或工具参数 `revealSecrets: true` 时才会返回。

## 账号规则

| 项目 | 规则 |
| --- | --- |
| Web 登录账号 | 每个面默认 `admin`，可按环境 / 按面单独设置；默认值可在「默认账号」中修改 |
| Web 登录密码 | **管理面必填**；业务面 / 租户面留空则「同管理面 Web 密码」，也可单独设置 |
| 后端账号 | 每个面默认 `sopuser`，可单独设置；默认值可在「默认账号」中修改 |
| 后端密码 | 优先级：该面自设 → 「默认账号」中设置的默认后端密码 → 管理面 Web 密码 |
| 服务器系统账号 | 默认 `root`，可单独设置；默认值可在「默认账号」中修改 |
| 服务器密码 | 可选；优先级：自设 → 「默认账号」中设置的默认服务器密码 → 未设置（不继承其他密码） |
| 来源标记 | 界面上以小标签显示每个值的来源：`自定义` / `默认`（默认账号）/ `同管理面`（继承管理面 Web 密码）/ `默认`（默认后端密码 / 默认服务器密码）/ `未设置` |

## 安装

先把仓库克隆到本机，再在 DSH 中对插件管理器执行 `install_bundle`，`target` 为仓库目录的绝对路径：

```
git clone https://github.com/lesswhite810/dsh-env-manager.git
plugin_manager install_bundle target=<克隆目录的绝对路径>
```

安装后：

- 左侧导航栏新增「环境管理」入口，打开**整页 GUI**（与「插件」页同级）
- 会话头部新增「环境」按钮，一键打开整页 GUI
- 右侧栏新增「环境管理」紧凑面板（指南页也有入口），可一键切到整页
- 新增斜杠命令 `/env`
- 新增 Agent 工具 `env_list` / `env_get` / `env_save` / `env_settings` / `env_delete` / `env_open`

> 安装为目录链接方式。更新时在仓库目录执行 `git pull`，然后在插件页禁用再启用本插件并刷新页面，才能加载新的 `client.js` / `index.js`。

## 兼容性

- 面板通过 `/api/env-manager/*` 访问 Host。DSH 提供 `connection` 服务时，请求交给它做 Host / Origin / Fetch Metadata 与登录校验；
- 较旧的 DSH 没有 `connection.requestRejection`，插件会退回到自带的同源围栏：**只放行本机回环地址（`127.0.0.1` / `localhost` / `[::1]`）或 webServer 监听地址上的同源请求**，远程访问一律拒绝（无法校验登录）。
- 若面板提示「加载失败 / 已拒绝」，请确认是通过 `http://127.0.0.1:<端口>` 或 DSH 自己打印的地址打开的界面，而不是别的域名或端口。

## 图形界面

界面文案全部为中文；所有颜色取自 DSH 主题 token，自动适配明 / 暗主题。

### 整页 GUI（左侧导航栏「环境管理」 / 会话头部「环境」）

- **环境列表**：卡片网格展示每个环境的名称、ID、类型标签、标签、版本、每个面的地址与账号摘要（`Web admin •••••• ［同管理面］`、`后端 sopuser •••••• ［默认］`；服务器为 `主机 192.168.1.53 · 登录方式 SSH · 服务 DNS / DHCP · 系统账号 root ••••••`）、更新时间；顶部有搜索框（按名称、地址、主机、服务、账号、标签等搜索）、标签筛选、统计（环境总数 / 服务器 / 含租户面 / 缺少管理面密码）、「默认账号」「刷新」「新建环境」按钮
- **每个地址**：点击地址用系统浏览器打开；「在应用内打开」「在浏览器中打开」「复制地址」按钮；服务器卡片可一键「复制登录命令」「复制主机地址」，有 Web 控制台时可直接打开
- **租户面未配置时不展示**（卡片、详情页、`env_open` 输出均省略该面）；缺少管理面地址的旧数据保留「未配置」提示
- **详情页**：应用 / 系统按面分块展示访问地址（打开 / 应用内打开 / 复制）、Web 登录与后端账号（显示 / 复制密码，默认打码，并标注密码来源）；服务器展示主机、登录方式、服务、Web 控制台、系统账号、登录命令；都有版本历史时间线、备注与创建 / 更新时间、编辑、两步确认删除
- **新建 / 编辑表单**：先选「环境类型」（应用 / 系统 ｜ 服务器）。应用 / 系统：基本信息 → 管理面（地址必填、Web 密码必填）→ 业务面（地址必填）→ 租户面（可选，填写地址后才出现账号项）；每个面可填 Web 账号 / Web 密码 / 后端账号 / 后端密码，留空即采用默认或继承规则。服务器：主机地址必填 + 端口 / 登录方式 / Web 控制台地址 / 服务说明 / 系统账号 / 密码。编辑时密码留空表示保持不变，可勾选「清除自设密码」恢复默认 / 继承；版本号变化时必须填写变更说明
- **默认账号**（页头齿轮）：分「应用 / 系统」「服务器」两组——默认 Web 账号（初始 `admin`）、默认后端账号（初始 `sopuser`）、默认后端密码（留空 = 不设置，恢复为「同管理面 Web 密码」）、默认服务器账号（初始 `root`）、默认服务器密码（留空 = 不设置）
- 窄屏自动切换为单列布局

### 右侧栏面板

- 紧凑卡片：每个面的地址与跳转按钮、Web / 后端账号摘要、显示 / 复制密码、版本历史、编辑、两步确认删除、「打开完整页面」按钮；可直接新建环境

### 主题适配

- 颜色全部通过 `--dem-*` 变量映射到 DSH 的 `--dsw-alias-*` / `--dsw-specific-*` token，例如主按钮 = `--dsw-alias-button-primary-fill`（文字用 `--dsw-alias-label-primary-foreground`），链接 = `--dsw-alias-link`，卡片 = `--dsw-alias-card-fill`，输入框 = `--dsw-specific-input-major`
- 对 DSH 原始 token 对比度不足 AA 的几处（次要文字、说明文字、链接、危险色、警告色）用 `color-mix()` 向前景色混合，在明暗两种主题下都满足 WCAG AA 4.5:1
- 图标全部使用 `currentColor` 单色绘制，跟随主题自动变色

### 对话中的用法

| 你可以说 | 调用的工具 |
| --- | --- |
| 「列出所有测试环境」 | `env_list` |
| 「dev 环境管理面的 Web 密码是多少」 | `env_get(id="dev", revealSecrets=true)` |
| 「把 test 环境升到 v2.3.0，业务面地址改成 …」 | `env_save(id="test", version="v2.3.0", changeNote="…", businessUrl="…")` |
| 「新增一个预发环境，带租户面」 | `env_save(id="uat", name="预发", businessUrl="…", adminUrl="…", adminWebPassword="…", tenantUrl="…")` |
| 「uat 业务面的后端密码单独设成 xxx」 | `env_save(id="uat", businessBackendPassword="xxx")` |
| 「默认后端账号改成 sysop」 | `env_settings(backendUsername="sysop")` |
| 「打开 prod 的管理面」 | `env_open(id="prod", plane="admin")` → 助手给出可点击链接，面板内可直接跳转 |
| 「登记 DNS 服务器 192.168.1.53」 | `env_save(id="dns", name="DNS 服务器", kind="server", host="192.168.1.53", access="ssh", service="DNS / DHCP")` |
| 「跳板机的登录命令」 | `env_open(id="jump")` → `ssh root@10.0.0.1 -p 3390` / `mstsc /v:10.0.0.1` |
| 「默认服务器账号改成 ops」 | `env_settings(serverUsername="ops")` |
| `/env`、`/env dev`、`/env dev --reveal` | 斜杠命令 |

`env_save` 参数（省略 = 保持不变，空字符串 = 清除自设值恢复默认 / 继承）：`id`、`name`、`kind`（`web` 应用 / 系统，默认；`server` 服务器）、`version`、`changeNote`、`businessUrl`、`adminUrl`、`tenantUrl`，以及每个面的 `adminWebUsername` / `adminWebPassword` / `adminBackendUsername` / `adminBackendPassword`（业务面 `business*`，租户面 `tenant*`）。新建应用 / 系统类型时 `adminWebPassword` 必填。服务器类型用 `host`、`port`、`access`（`ssh` / `rdp` / `web` / `other`）、`consoleUrl`、`service`、`serverUsername`、`serverPassword`。

`env_settings` 参数：`webUsername`、`backendUsername`、`backendPassword`、`serverUsername`、`serverPassword`；不带参数调用即查看当前默认值。

## 数据存储

- 环境记录：DSH storage domain `envmanager`（表 `envs`、`settings`），由 profile 的 storage backend（默认 JSON 文件）持久化。
- 密码：DSH credentials，key 为 `envmanager/<envId>`，grant 记录 `{ web: { admin?, business?, tenant? }, backend: { admin?, business?, tenant? } }`；默认后端密码保存在 `envmanager/defaults`。
- 旧版数据（单一登录账号 / 后台账号、`loginPassword` / `adminPassword`）在读取时自动映射到新结构，再次保存后完成迁移。

## 开发

纯 JavaScript，无需构建。Host 半部见 `index.js`，Client 半部见 `client.js`，Client 通过 `/api/env-manager/*` HTTP 路由与 Host 通信（沿用 DSH 的 Origin / Fetch Metadata 校验）。

运行测试（单元 + Host 集成 + Client 冒烟，PowerShell）：

```
cd D:\Code\dsh-env-manager
node .test/stubs.mjs; node .test/run.mjs; node .test/integration.mjs; node .test/client.mjs
Remove-Item -Recurse -Force node_modules/@deepseek-ai   # 清理测试桩，避免遮蔽真实的 DSH 包
```

### 界面预览

`.test/preview/index.html` 是一个独立的预览页：加载真实的 `client.js`、React 和 DSH 主题样式（`.test/deps/design-platform.css`），用 mock 数据渲染各个视图（mock 完整实现了账号继承 / 默认值规则，可新建、编辑、改默认账号），便于在浏览器中检查明暗主题效果：

```
file:///D:/Code/dsh-env-manager/.test/preview/index.html?view=page&theme=light&fast=1
```

- `view`：`page` | `detail` | `edit` | `new` | `panel` | `card` | `card-compact` | `settings` | `header` | `empty` | `error`
- `theme`：`light` | `dark`
- `id`：`detail` / `edit` 视图指定的环境 ID
- `fast=1`：去掉模拟网络延迟

控制台执行 `window.__audit()` 可对当前页面做 WCAG 对比度检查。`.test/preview/shot-*.png` 为最近一次截图。

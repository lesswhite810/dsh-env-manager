# 环境管理 · 详细说明

## 环境模型

一个环境 = 环境信息 + 环境内容列表。

- **环境信息**：标识（小写字母 / 数字 / 连字符，保存后不可改）、名称、当前版本、标签、备注、版本历史（改版本号时自动记录旧版本，最多 50 条；变更说明可选）。
- **环境内容**：每项有一个类型、可选别名和类型对应的字段。同一环境可包含任意多个内容，类型可重复（标识自动生成为 `admin`、`business`、`business-2`…，也可在对话工具里指定 `key`）。

| 类型 | 类别 | 字段 | 账号 |
| --- | --- | --- | --- |
| 管理面 `admin` | web | 地址（可选，http/https） | Web 登录、后端账号 |
| 业务面 `business` | web | 地址（可选） | Web 登录、后端账号 |
| 租户面 `tenant` | web | 地址（可选） | Web 登录、后端账号 |
| 服务器 `server` | server | 主机地址（必填，IP / 域名，可带端口；IPv6 用方括号）、端口、登录方式、Web 控制台地址、服务说明 | 系统账号 |

校验规则只有两条：web 类内容填了地址则必须是 http(s)；server 类内容必须填主机地址。其余均为可选。

### 新建流程

界面新建环境时默认只有一个「服务器」内容：可把它改成管理面 / 业务面 / 租户面（字段随之切换，别名保留），或用「添加内容」继续追加（追加时可选类型）。

### 扩展类型

插件配置 `extraTypes`（数组，元素 `key` / `label` / `category`）。`category: web` 的类型拥有地址 + Web 登录 + 后端账号；`category: server` 的类型拥有主机字段 + 系统账号。类型列表通过 `GET /api/env-manager/types` 下发到界面与工具。

## 账号与密码

每个内容独立保存账号；未单独设置时按下面的顺序回退（界面上会标注来源）：

| 账号 / 密码 | 回退顺序 |
| --- | --- |
| Web 登录账号 | 自定义 → 默认 Web 账号（`admin`） |
| Web 密码 | 自定义 → 第一个设置了密码的「管理面」内容的 Web 密码（标注「同管理面」） |
| 后端账号 | 自定义 → 默认后端账号（`sopuser`） |
| 后端密码 | 自定义 → 默认后端密码（标注「默认」）→ 管理面 Web 密码（标注「同管理面」） |
| 系统账号 | 自定义 → 默认服务器账号（`root`） |
| 服务器密码 | 自定义 → 默认服务器密码（不继承 Web 密码） |

默认账号与默认密码在「默认账号」对话框修改，分别存于 storage-domain `settings` 表与 credentials `envmanager/defaults`；密码永不出现在配置里，工具与面板默认只返回「是否已设置 / 来源」，显式 `revealSecrets` / `--reveal` 才返回明文。

## 图形界面

- **整页（左侧导航「环境管理」）**：搜索 + 类型筛选 + 统计；环境卡片逐行列出内容：类型、地址或主机、账号摘要；地址栏按钮 `↗` 系统浏览器、`⊡` 应用内浏览器、`⧉` 复制；服务器提供「复制登录命令」（SSH `ssh user@host -p port`，远程桌面 `mstsc /v:host[:port]`，Web 控制台直接给地址）。
- **详情**：每个内容一段：地址与打开按钮、Web 登录 / 后端账号（或系统账号）可显示、复制；版本历史；备注；删除（二次确认）。
- **编辑**：环境信息 + 内容列表（每项类型下拉、字段、删除），「添加内容」。
- **右侧栏页签**：紧凑卡片，可跳转整页。
- 主题：全部颜色来自 DSH `--dsw-*` 变量并按 WCAG AA 做了对比度校正，浅色 / 深色主题均已验证。

## 对话工具

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `env_list` | — | 全部环境（含默认账号设置与类型列表） |
| `env_get` | `id`，`revealSecrets?` | 单个环境详情 |
| `env_save` | `id`、`name`、`version?`、`changeNote?`、`tags?`、`note?` | 新建 / 修改环境信息（不改内容） |
| `env_component_set` | `id`、`key?`、`type?`、`name?`、`url?`、`host?`、`port?`、`access?`、`consoleUrl?`、`service?`、`webUsername?`、`webPassword?`、`backendUsername?`、`backendPassword?`、`serverUsername?`、`serverPassword?` | 带 `key` 修改，否则新增 |
| `env_component_remove` | `id`、`key` | 删除内容（连同其密码） |
| `env_settings` | `webUsername?`、`backendUsername?`、`serverUsername?`、`backendPassword?`、`serverPassword?` | 无参 = 查看；空字符串 = 清除 / 恢复内置默认 |
| `env_open` | `id`、`component?`（key 或类型） | 返回链接与登录命令的 Markdown |
| `env_delete` | `id` | 删除环境及其密码 |

斜杠命令：`/env`（列表）、`/env <id>`（详情）、`/env <id> --reveal`（含明文密码）。

## HTTP 接口（面板使用）

`/api/env-manager`：`GET /types`；`GET|POST /settings`；`GET /envs`、`POST /envs`；`GET|POST|DELETE /envs/:id`；`GET /envs/:id/secrets`。响应统一 `{ ok, result | code, error }`。鉴权：新版 DSH 走 `connection.requestRejection`；旧版回退为本机回环地址 + 同源围栏。

## 存储

- storage-domain 单元 `envmanager`（版本 4，兼容 1–3）：`envs` 表存环境，`settings` 表存默认账号。
- credentials：`envmanager/<id>` → `{ components: { [key]: { webPassword?, backendPassword?, serverPassword? } } }`；`envmanager/defaults` → `{ backendPassword?, serverPassword? }`。
- 旧数据（按「面」存储的 1.x 版本、`kind: server` 的 1.1 版本）在读取时自动迁移，下次保存写回新结构。

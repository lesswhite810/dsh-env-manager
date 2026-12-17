# 环境管理 · 详细说明

## 环境模型

一个环境 = 环境信息 + 环境内容列表。

- **环境信息**：标识（小写字母 / 数字 / 连字符，保存后不可改）、名称、当前版本、标签、备注、版本历史（改版本号时自动记录旧版本，最多 50 条；变更说明可选）。
- **环境内容**：每项有一个类型、可选别名和类型对应的字段。同一环境可包含任意多个内容，类型可重复（标识自动生成为 `admin`、`business`、`business-2`…，也可在对话工具里指定 `key`）。

内置类型只有「主机」，其余 Web 类型由用户在「类型管理」里添加。下表是常用类型的示例：

| 类型（示例） | 类别 | 常用必填项（可配置） | 其他字段 | 账号 |
| --- | --- | --- | --- | --- |
| 管理面 `admin` | Web 应用 | 地址、Web 密码 | 所在主机、Web 账号、后端账号、后端密码 | Web 登录、后端账号 |
| 业务面 `business` | Web 应用 | 地址、Web 密码 | 同上 | Web 登录、后端账号 |
| 租户面 `tenant` | Web 应用 | 地址、Web 密码 | 同上 | Web 登录、后端账号 |
| Web 控制台 `console` | Web 应用 | 地址 | 同上 | Web 登录、后端账号 |
| 主机 `server`（内置） | 主机 | 主机地址（固定） | 端口、服务说明 | 系统账号 |

- **Web 应用**：用浏览器访问的地址。填 `1.1.1.1:31943`、`app.example.com/path`、`[::1]:8080` 这类不带协议的地址时自动补全为 `http://`（表单里可切换 `https://`），也接受完整 URL；其他协议会被拒绝并提示改用「主机」。可选「所在主机」：关联同一环境里的一个主机类内容后，详情页与 `env_open` 会显示该主机的地址和登录命令（`hostKey`，新建时可用 `#序号` 引用同次提交里的第 N 个内容）。
- **主机**：用 SSH 登录的机器。主机地址必须是 IP / 域名（可带端口，`[IPv6]:端口` 亦可），不能带协议或路径；登录命令固定为 `ssh user@host -p port`（22 省略）。没有 Web 界面的服务（如 DNS 服务器）只建一个主机即可；需要记录它的管理页面时另加一个「Web 控制台」内容并关联到该主机。

校验规则：每个类型有各自的必填项集合（见「类型管理」）。普通字段为空即报错；密码类必填项按**解析后是否存在**判断——自己的 Web 密码、或留空时回退到的默认后端密码 / 默认主机密码，都算已设置；账号类必填项要求显式填写，默认账号不算。Web 应用填了地址则必须是 http(s)（自动补全后）。

### 类型管理

- 页面右上「类型管理」列出所有类型：名称、标识、类别、必填项、内置 / 自定义。
- 新增：名称 + 标识（`^[a-z][a-z0-9-]*$`，创建后不可改）+ 类别（创建后不可改）+ 必填项；新类型默认带同类别的内置必填项。
- 修改：名称与必填项，所有类型均可。
- 删除：任何类型（包括内置的「主机」）均可删除；仍被环境使用时拒绝并列出环境。删除的内置类型列在「已删除的内置类型」中，可恢复。
- 可配置的必填项：Web 应用类 → 地址、Web 账号、Web 密码、后端账号、后端密码；主机类 → 主机地址（固定必填）、端口、服务说明、系统账号、密码。
- 也可用插件配置 `extraTypes` 预置类型（启动时只补齐缺失的类型，不覆盖界面上的修改），元素 `key` / `label` / `category` / `required`。

## 账号与密码

每个内容独立保存账号；未单独设置时按下面的顺序回退（界面上会标注来源）：

| 账号 / 密码 | 回退顺序 |
| --- | --- |
| Web 登录账号 | 自定义 → 默认 Web 账号（`admin`） |
| Web 密码 | 仅自定义（每个 Web 应用各自设置，不继承） |
| 后端账号 | 自定义 → 默认后端账号（`sopuser`） |
| 后端密码 | 自定义 → 默认后端密码（标注「默认」） |
| 系统账号 | 自定义 → 默认主机账号（`root`） |
| 主机密码 | 自定义 → 默认主机密码 |

默认账号与默认密码在「默认账号」对话框修改，分别存于 storage-domain `settings` 表与 credentials `envmanager/defaults`；密码永不出现在配置里，工具与面板默认只返回「是否已设置 / 来源」，显式 `revealSecrets` / `--reveal` 才返回明文。

## 图形界面

- **整页（左侧导航「环境管理」）**：搜索 + 标签筛选；筛选只针对写成「名:值」的标签（如 `环境:开发`、`构建:日构建`），每个筛选条件（标签名）占一行：左侧是条件名，右侧是取值按钮，点一下即选中（高亮），再点一下取消，有选中项时可用「清除筛选」一键清空。条件逐级出现：第 1 行始终显示，选中上一行的取值后才出现下一行；每一行只列出排在它前面的已选条件筛出的范围内的取值（鼠标悬停显示数量）；切换上一行的取值时，下级已选条件只保留仍然存在的取值，取消上一行则连同下级一起清除。条件的先后 = 标签名在环境上的书写顺序（取各环境中的平均位置，越靠前优先级越高；相同时环境数多的在前，再按名称），例如把 `环境:…` 写在 `构建:…` 前面，筛选时就是 环境 → 构建；普通标签只展示不筛选；环境卡片逐行列出内容：类型、地址或主机、所在主机、账号摘要；地址栏按钮 `↗` 系统浏览器、`⊡` 应用内浏览器、`⧉` 复制；主机提供「复制登录命令」与「复制主机地址」，并显示运行内容；详情页里每个内容的地址可直接点击，在系统浏览器中打开。
- **详情**：每个内容一段：Web 应用 = 地址与打开按钮、所在主机及其登录命令、Web 登录 / 后端账号；主机 = 主机地址、服务说明、系统账号、登录命令、运行内容；账号操作为带文字的按钮：复制账号（人像图标）、显示 / 隐藏密码、复制密码（钥匙图标）；版本历史；备注；删除（二次确认）。
- **编辑**：环境信息 + 内容列表（每项类型下拉、字段、删除），「添加内容」。新建时默认带一个「主机」内容（没有主机类类型时为空），可改成其他类型（字段随之切换，别名保留）；Web 应用的地址由「协议」下拉 + 地址输入框组成，「所在主机」下拉列出同环境里的主机类内容；必填项随类型配置变化并以 `*` 标记（编辑时已保存的密码不强制重填）。
- **类型管理**：右上按钮，增删改类型与必填项、恢复已删除的内置类型（见上文）。
- **连通性测试**（手工触发）：列表页「测试全部」测试所有环境，卡片上的「测试」只测该环境，详情页「测试连通性」同。测试后卡片标题旁显示「全部可达 / 可达，证书有提醒 / 可达，有服务报错 / 部分不可达 / 全部不可达」，每个内容行首的圆点表示该项结果（绿 = 可达，橙 = 证书提醒或服务返回错误，红 = 不可达）；详情页每个内容下有一行「连通性」明细。测试从运行 DSH 的机器发起：Web 地址 = HTTP GET（超时 5 秒；状态码 ≥ 500 记为服务返回错误；证书校验未通过按可达并提醒原因；`https://` 握手失败时区分「对方是 HTTP 服务」与「仅支持较旧 TLS」）；主机 = 连接 SSH 端口。不可达时显示原因，包括「连接被本机拒绝（防火墙或安全软件禁止 DeepSeek Harness 访问该地址或端口）」。不使用账号密码，结果只保留在当前页面。
- **右侧栏页签**：紧凑卡片，可跳转整页。
- **会话顶部「环境」页签**：注册为 DSH 的会话视图页签（插槽 `conversation.view`，条目 id `env-manager`，`label` 为「环境」，`order` 50），与「对话」等页签并列，不再注册会话标题栏按钮。页签内是整页的同一套界面（`EnvView` = `EnvPageBody` 的 `embedded` 模式），区别只是没有「返回会话」按钮——切换页签即可回到对话；内容区 `.dem-view` 铺满会话视图区域并在内部滚动（`flex: 1; min-height: 0`，根节点 `isolation: isolate` 以免盖住页签行）。每次切到该页签都会重新加载环境列表。DSH 在空白会话（尚未开始对话）中不显示页签行，开始对话后才出现；DSH 没有该插槽（旧版本）时不注册，左侧导航与右侧栏入口不受影响。
- **DSH 设置 → 环境管理**（`settings.section` id `env-manager`）：三个开关，保存在 `settings` 表并与默认账号一起由 `GET|POST /settings` 读写（`showSidebar`、`showHeaderButton`、`revealPasswords`，均为可选布尔值；对话框工具 `env_settings` 的入参与输出不包含它们）。「显示侧边栏入口」关闭时注销左侧导航入口，「显示会话顶部页签」关闭时注销会话页签（对应的存储键仍为 `showHeaderButton`）；页签与导航入口只在各自的开关变化时重新注册，其他开关变化不会让正在使用的页签重新挂载；「密码直接显示明文」开启时卡片与详情页进入即读取并显示密码，不再提供「显示 / 隐藏密码」按钮。开关控件使用 DSH 的 `Switch` 组件，取不到时使用插件自带的备用开关。
- 主题：全部颜色来自 DSH `--dsw-*` 变量并按 WCAG AA 做了对比度校正，浅色 / 深色主题均已验证。

## 对话工具

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `env_list` | — | 全部环境（含默认账号设置与类型列表） |
| `env_get` | `id`，`revealSecrets?` | 单个环境详情 |
| `env_save` | `id`、`name`、`version?`、`changeNote?`、`tags?`、`note?` | 新建 / 修改环境信息（不改内容） |
| `env_component_set` | `id`、`key?`、`type?`、`name?`、`url?`、`hostKey?`、`host?`、`port?`、`service?`、`webUsername?`、`webPassword?`、`backendUsername?`、`backendPassword?`、`serverUsername?`、`serverPassword?` | 带 `key` 修改，否则新增；`url` 自动补全 `http://` |
| `env_component_remove` | `id`、`key` | 删除内容（连同其密码） |
| `env_types` | — | 列出内容类型（含必填项）与已删除的内置类型 |
| `env_type_set` | `key`、`label?`、`category?`（`web` / `server`）、`requireUrl?`、`requireWebUsername?`、`requireWebPassword?`、`requireBackendUsername?`、`requireBackendPassword?`、`requirePort?`、`requireService?`、`requireServerUsername?`、`requireServerPassword?` | 新增 / 修改类型；省略的项保持不变 |
| `env_type_delete` | `key` | 删除类型（仍被使用时拒绝；内置的「主机」也可删除） |
| `env_type_restore` | `key` | 恢复已删除的内置类型 |
| `env_settings` | `webUsername?`、`backendUsername?`、`serverUsername?`、`backendPassword?`、`serverPassword?` | 无参 = 查看；空字符串 = 清除 / 恢复内置默认 |
| `env_open` | `id`、`component?`（key 或类型） | 返回链接与登录命令的 Markdown |
| `env_check` | `id?` | 连通性测试：每个内容的可达状态、状态码与耗时（Markdown）；省略 `id` 测试全部环境 |
| `env_delete` | `id` | 删除环境及其密码 |

斜杠命令：`/env`（列表）、`/env <id>`（详情）、`/env <id> --reveal`（含明文密码）。

## HTTP 接口（面板使用）

`/api/env-manager`：`GET /types`（含已删除的内置类型）、`POST|DELETE /types/:key`、`POST /types/:key/restore`；`GET|POST /settings`；`GET /envs`、`POST /envs`；`GET|POST|DELETE /envs/:id`；`GET /envs/:id/secrets`；`POST /envs/:id/check`（测试一个环境 → `{ id, checkedAt, results: [{ key, category, target, state: ok | error | fail | skip, ms, status?, code?, message?, tlsError? }], summary: { ok, error, fail, skip } }`）、`POST /check`（测试全部 → `{ checks: [...] }`）。响应统一 `{ ok, result | code, error }`。鉴权：新版 DSH 走 `connection.requestRejection`；旧版回退为本机回环地址 + 同源围栏。

## 存储

- storage-domain 单元 `envmanager`（版本 5，兼容 1–4）：`envs` 表存环境，`settings` 表存默认账号与界面开关（`showSidebar`、`showHeaderButton`、`revealPasswords`），`types` 表存所有自定义类型与被修改过的内置类型（`{ key, label, category, required }`），内置的「主机」被删除时以 `deleted: true` 标记。
- credentials：`envmanager/<id>` → `{ components: { [key]: { webPassword?, backendPassword?, serverPassword? } } }`；`envmanager/defaults` → `{ backendPassword?, serverPassword? }`。
- 旧数据（按「面」存储的 1.x 版本、`kind: server` 的 1.1 版本）在读取时自动迁移，下次保存写回新结构。
- 升级到 1.5 时，仍被环境使用的旧内置 Web 类型（管理面 / 业务面 / 租户面 / Web 控制台）自动转换为同名自定义类型；此前靠继承管理面密码的 Web 应用需要各自补填 Web 密码。

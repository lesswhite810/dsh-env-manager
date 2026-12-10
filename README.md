# dsh-env-manager · 环境管理插件

DeepSeek Harness（DSH）插件：在对话和图形界面里统一管理「环境」——每个环境由环境信息 + 任意多个**环境内容**组成。环境内容分两类：**Web 应用**（用浏览器打开的地址）和**主机**（用 SSH 登录的机器）。内置类型只有「主机」；管理面、业务面、租户面、Web 控制台等 Web 类型由你按需在「类型管理」里添加（名称、标识、必填项都可配置）。下表是常用类型的示例：

| 类型（示例） | 类别 | 常用必填项 | 其他字段 | 账号 |
| --- | --- | --- | --- | --- |
| 管理面 `admin` | Web 应用 | 地址、Web 密码 | 所在主机、Web 账号、后端账号、后端密码 | Web 登录 + 后端账号 |
| 业务面 `business` | Web 应用 | 地址、Web 密码 | 同上 | Web 登录 + 后端账号 |
| 租户面 `tenant` | Web 应用 | 地址、Web 密码 | 同上 | Web 登录 + 后端账号 |
| Web 控制台 `console` | Web 应用 | 地址 | 同上 | Web 登录 + 后端账号 |
| 主机 `server`（内置） | 主机 | 主机地址（固定） | 端口、服务说明 | 系统账号 |

- 同一环境里可任意组合、同类型可多个（例如两个业务面，可加别名区分）。
- 新建环境默认带一个「主机」内容（没有主机类类型时为空），可改成其他类型，也可继续添加。
- **Web 应用与主机分开建模**：`1.1.1.1:31943` 这类用浏览器访问的地址填在 Web 应用里（协议自动补全为 `http://`，可切换 `https://`）；`1.1.1.1:22` 这类登录入口填在主机里（主机地址 + 端口，自动生成 `ssh` 命令）。Web 应用可选「所在主机」，详情页显示该主机及登录命令；主机卡片显示运行内容。没有 Web 界面的服务（如 DNS 服务器）只建一个主机即可。
- **必填项由类型决定，且可以配置**：页面上「类型管理」里可新增 / 删除类型、勾选每个类型的必填项（地址、Web 账号、Web 密码、后端账号、后端密码 / 端口、服务说明、系统账号、密码）。密码类必填项按「解析后是否存在」判断（自己的密码，或后端 / 主机密码留空时的默认密码）；账号类必填项要求显式填写（默认账号不算）。
- 类型既可在界面里管理，也可通过插件配置 `extraTypes` 预置（见下文）。

## 安装

1. `git clone https://github.com/lesswhite810/dsh-env-manager.git`
2. DSH → 设置 → 插件 → 安装本地目录 → 选择克隆目录（或对 DSH 说「用 plugin_manager 安装 D:\path\to\dsh-env-manager」）。
3. 安装后：左侧导航栏出现「环境管理」整页；会话标题栏出现「环境」按钮；右侧栏也有一个「环境管理」页签。
4. 更新：`git pull` 后在插件页把「环境管理」禁用再启用，并刷新页面（本地目录安装是链接方式，不会自动加载新代码）。

### 兼容性

- 新版 DSH（带 `connection.requestRejection`）：面板请求交给 DSH 做登录 / 同源校验。
- 旧版 DSH：插件自带回环地址同源围栏，只允许本机访问面板接口，跨站请求一律 403。
- 密码使用 DSH credentials（`credentials.modifyRecord`），环境记录使用 storage-domain JSON 后端；旧版本数据自动迁移（见「数据存储」）。

## 账号规则

| 项 | 默认值 | 说明 |
| --- | --- | --- |
| Web 登录账号 | `admin` | 每个内容可单独设置；留空取默认 |
| Web 密码 | — | 每个 Web 应用各自设置，不继承；留空即未设置 |
| 后端账号 | `sopuser` | 每个内容可单独设置；留空取默认 |
| 后端密码 | — | 留空：默认后端密码 |
| 系统账号（主机） | `root` | 留空取默认 |
| 主机密码 | — | 留空取默认主机密码 |

默认值都可在「默认账号」对话框（页面右上齿轮）修改：Web 账号 / 后端账号 / 主机账号、默认后端密码、默认主机密码。密码显示处会标注来源：`默认` / `未设置`。

## 类型管理

页面右上「类型管理」：

- 列表显示所有类型（名称、标识、类别、必填项、内置 / 自定义）。
- **新增类型**：名称 + 标识（小写字母 / 数字 / 连字符，创建后不可改）+ 类别（`web` = 地址 + Web 登录 + 后端账号；`server` = 主机 + 系统账号，创建后不可改）+ 必填项。新类型默认继承同类别的内置必填项。
- **修改**：所有类型都可改名称和必填项。
- **删除**：任何类型（包括内置的「主机」）都可删除；若仍有环境在用会拒绝并列出这些环境，先改掉它们再删。删除的内置类型会出现在下方「已删除的内置类型」，可一键恢复。

## 图形界面

- **整页**：卡片列表采用瀑布流布局（卡片从上到下依次排列，不受同一行其他卡片高度影响），每张卡每行一个内容：类型标签、地址或主机、所在主机、Web / 后端账号摘要，账号摘要旁可直接复制账号（人像图标）、`👁` 显示该行密码、复制密码（钥匙图标）；密码逐行独立显示）；标签显示在标题下方单独一行，不会挤掉名称。另有搜索、按标签筛选（只有写成「名:值」的标签可筛选，如 `环境:开发`、`项目:A`：搜索框下方每个筛选条件（标签名）占一行，列出该条件的全部取值，点一下即筛选，再点一下取消，「清除筛选」一键清空；条件按取值数量从多到少排列，默认只显示前三个，其余点「展开」；已选中的条件收起时也会保留；选中后其他条件只列出当前范围内存在的取值；其他标签只在卡片上展示，不参与筛选）；详情页（每个内容的地址可直接点击打开，以及地址与账号、所在主机及其登录命令、显示 / 复制账号与密码、版本历史、备注）；编辑表单（环境信息 + 环境内容列表，每项可选类型、填字段、删除，「添加内容」追加；必填项随类型配置变化，带 `*` 标记）。
- **跳转**：地址栏 `↗` 系统浏览器打开，`⊡` 应用内浏览器打开，`⧉` 复制地址；主机 `⧉` 复制登录命令（`ssh user@host -p port`）。
- **右侧栏页签**：紧凑卡片，点击「完整页面」跳到整页。
- **会话标题栏「环境」按钮**：直接打开整页。整页标题左侧的「←」按钮（返回会话）可回到当前会话；从左侧导航进入整页时同样可用。
- **DSH 设置 → 环境管理**：三个开关，修改后立即生效并记住——「显示侧边栏入口」「显示会话顶部按钮」（关闭后对应入口消失）、「密码直接显示明文」（开启后卡片和详情页直接显示密码，不再提供「显示 / 隐藏密码」按钮；关闭后恢复为掩码，需要时逐个点击显示）。详情页的账号操作是带文字的按钮：复制账号、显示 / 隐藏密码、复制密码。
- **连通性测试**：手工触发。列表页「测试全部」一次测完所有环境，卡片上的「测试」只测单个环境；测试后卡片标题旁显示「全部可达 / 可达，证书有提醒 / 可达，有服务报错 / 部分不可达 / 全部不可达」，每个内容行首的圆点表示该项结果（绿 = 可达，橙 = 证书提醒或服务返回错误，红 = 不可达），详情页每个内容下显示「连通性 HTTP 200 · 86 ms」之类的明细。测试从运行 DSH 的这台机器发起，只测网络可达，不验证账号密码；结果只保留在当前页面，刷新后清空。
- 适配浅色 / 深色主题（使用 DSH `--dsw-*` 主题变量，并对低对比度的链接 / 次要文字 / 警告色做了 WCAG AA 校正）。

## 连通性测试

| 内容 | 测试方式 | 结果 |
| --- | --- | --- |
| Web 应用 / 系统（有地址） | 从本机发起 HTTP GET，超时 5 秒 | 可达（显示状态码与耗时）；证书校验未通过记为「可达，证书有提醒」并注明原因（自签名 / 已过期 / 与域名不匹配 / 证书链不受信任）；状态码 ≥ 500 记为「服务返回错误」；连接被拒绝 / 超时 / 域名解析失败记为不可达 |
| Web 应用 / 系统（未填地址） | 不测试 | 显示「未配置地址」 |
| 主机 | 从本机连接 SSH 端口（默认 22，可按内容填写的端口） | 可达（显示耗时）或不可达（显示原因） |

证书校验未通过（例如自签名证书）不会判为失败：测试时只看服务是否在线，证书问题作为提醒显示。`https://` 地址握手失败时会进一步判断：同一端口其实是 HTTP 服务 → 提示「应使用 http://」；只支持较旧 TLS 版本 → 提示可连接但常规 HTTPS 请求失败。不可达时会写明原因，例如「连接被拒绝（端口未开放）」「连接超时」「连接被本机拒绝（防火墙或安全软件禁止 DeepSeek Harness 访问该地址或端口）」。连通性测试不使用保存的账号密码，也不会发起登录。对话中使用 `env_check { id }`（省略 `id` 则测试全部环境）。

## 在对话中使用

| 你可以说 | 背后调用 |
| --- | --- |
| 「列出所有环境」 | `env_list` |
| 「看看 prod 环境详情」 | `env_get { id: "prod" }` |
| 「新建环境 demo，名称 演示」 | `env_save { id, name }` |
| 「给 demo 加一台主机 192.168.1.53（DNS）」 | `env_component_set { id: "demo", type: "server", host: "192.168.1.53", service: "DNS" }` |
| 「demo 的业务面 1.1.1.1:31943 部署在主机 server 上」 | `env_component_set { id: "demo", type: "business", url: "1.1.1.1:31943", hostKey: "server" }`（地址自动补全为 `http://`） |
| 「把 demo 的管理面地址改成 https://admin.demo.com，Web 密码 123」 | `env_component_set { id: "demo", key: "admin", url, webPassword }` |
| 「demo 增加第二个业务面」 | `env_component_set { id: "demo", type: "business", url }` |
| 「删掉 demo 的租户面」 | `env_component_remove { id: "demo", key: "tenant" }` |
| 「默认后端账号改成 svc」 | `env_settings { backendUsername: "svc" }` |
| 「有哪些内容类型？」 | `env_types` |
| 「新增类型 堡垒机 bastion，主机类，端口必填」 | `env_type_set { key: "bastion", label: "堡垒机", category: "server", requirePort: true }` |
| 「租户面的地址不用必填」 | `env_type_set { key: "tenant", requireUrl: false }` |
| 「删掉 bastion 类型」 | `env_type_delete { key: "bastion" }`（仍被使用时会拒绝） |
| 「恢复主机类型」 | `env_type_restore { key: "server" }` |
| 「打开 prod 的管理面」 | `env_open { id: "prod", component: "admin" }` → 返回可点击链接 / 登录命令 |
| 「测试一下 prod 的连通性」 | `env_check { id: "prod" }`（省略 `id` 测试全部）→ 返回每个内容的可达状态 |
| `/env`、`/env prod`、`/env prod --reveal` | 斜杠命令（`--reveal` 才显示明文密码） |

参数语义：省略 = 保持不变，空字符串 = 清除 / 恢复默认；`env_component_set` 带 `key` = 修改该内容，不带 `key` 带 `type` = 新增。必填校验失败时工具会说明缺哪一项（例如 `「业务面」必须填写地址（url）。`）。

### 扩展内容类型

两种方式，效果相同（界面里管理的类型持久化在存储里；配置项只在启动时补齐缺失的类型，不会覆盖界面上的修改）：

1. 界面：「类型管理」→ 新增 / 修改 / 删除，见上文。
2. 插件配置 `extraTypes`（`category` 决定字段与账号规则：`web` = 地址 + Web 登录 + 后端账号；`server` = 主机 + 系统账号）：

```yaml
extraTypes:
  - key: bastion
    label: 堡垒机
    category: server
    required: { port: true, serverPassword: true }
  - key: report
    label: 报表系统
    category: web
```

`key` 需满足 `^[a-z][a-z0-9-]*$`，不能与未删除的内置类型重名。配置后对话工具与界面（类型下拉框）立即可用。

> 插件不声明配置表单（本地目录链接安装的插件拿不到 DSH 自带的 schemastery 实例），`extraTypes` 请直接写在插件条目的 `config` 里（设置 → 插件 → 该插件的配置文件，或 profile 的 `cordis.patch.yml`）。

## 数据存储

- 环境记录：DSH storage-domain 单元 `envmanager`（JSON 文件，桌面版位于 `<profile>/../storages/envmanager.json`），结构 `{ id, name, version, tags, note, components: [{ key, type, name?, url?, hostKey? | host?, port?, service?, webUsername?, backendUsername?, serverUsername? }], history, createdAt, updatedAt }`（`url`/`hostKey` 属于 Web 应用，`host`/`port`/`service` 属于主机，账号字段两者都可能有）。
- 密码：credentials 记录 `envmanager/<环境标识>`，`{ components: { [key]: { webPassword?, backendPassword?, serverPassword? } } }`；默认密码在 `envmanager/defaults`。
- 类型：同一单元的 `types` 表（`{ key, label, category, required }`）；内置的「主机」被删除时写入 `deleted: true`，恢复时删除该行。
- 迁移：1.x 版本的「面」模型 / `kind: server` 记录与密码在读取时自动转换为内容列表，保存后写回新结构；凭据迁移无需手动处理。1.3 及以前主机上的「Web 控制台地址」会拆成一个「Web 控制台」内容并关联到该主机。1.5 及以前主机上的「登录方式」字段已移除（主机一律按 SSH 生成命令），旧数据读取时自动丢弃该字段。
- 升级到 1.5：旧版本内置的管理面 / 业务面 / 租户面 / Web 控制台若仍被环境使用，会自动转换成同名的自定义类型（必填项：地址、Web 密码）；未使用的不再出现。此前靠继承管理面密码的 Web 应用会显示「未设置」，需要为它们各自填写 Web 密码。

## 开发

```bash
# 单元测试（纯函数）+ Host 集成测试（HTTP 路由 / 工具 / 命令）+ Client 冒烟测试（SSR / API / 跳转）
cd dsh-env-manager
node .test/stubs.mjs            # 生成 @deepseek-ai/* 测试桩
node .test/run.mjs
node .test/integration.mjs
node .test/client.mjs           # 需要 .test/deps/node_modules/react*（见 .test/deps/README.md）
rm -rf node_modules/@deepseek-ai  # 删除测试桩（真实运行时由 DSH 提供）
```

界面预览（真实主题 CSS + 模拟数据）：见 `.test/deps/README.md`，打开 `.test/preview/index.html?view=page|detail|edit|new|panel|card|settings|types&theme=light|dark`。

目录：`index.js`（Host：工具、命令、HTTP 接口、存储）、`client.js`（界面）、`locale/`、`icon.svg`、`docs/DETAIL.md`。

## License

MIT

# dsh-env-manager · 环境管理插件

DeepSeek Harness（DSH）插件：在对话和图形界面里统一管理「环境」——每个环境由环境信息 + 任意多个**环境内容**组成。内置 4 种内容类型：

| 类型 | 类别 | 字段 | 账号 |
| --- | --- | --- | --- |
| 管理面 `admin` | web | 地址（可选） | Web 登录 + 后端账号 |
| 业务面 `business` | web | 地址（可选） | Web 登录 + 后端账号 |
| 租户面 `tenant` | web | 地址（可选） | Web 登录 + 后端账号 |
| 服务器 `server` | server | 主机地址（必填）、端口、登录方式（SSH / 远程桌面 / Web 控制台 / 其他）、Web 控制台地址、服务说明 | 系统账号 |

- 同一环境里可任意组合、同类型可多个（例如两个业务面，可加别名区分）。
- 新建环境默认只带一个「服务器」内容，可改成管理面 / 业务面，也可继续添加。
- 管理面 / 业务面没有必填项（地址留空也可保存，填了则必须是 http(s)）。
- 类型可扩展：通过插件配置 `extraTypes` 追加自定义类型（见下文）。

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
| Web 密码 | — | 管理面 / 业务面 / 租户面留空时，取第一个设置了密码的「管理面」的 Web 密码 |
| 后端账号 | `sopuser` | 每个内容可单独设置；留空取默认 |
| 后端密码 | — | 留空：默认后端密码 → 管理面 Web 密码 |
| 系统账号（服务器） | `root` | 留空取默认 |
| 服务器密码 | — | 留空取默认服务器密码（不继承管理面 Web 密码） |

默认值都可在「默认账号」对话框（页面右上齿轮）修改：Web 账号 / 后端账号 / 服务器账号、默认后端密码、默认服务器密码。密码显示处会标注来源：`同管理面` / `默认` / `未设置`。

## 图形界面

- **整页**：卡片列表（每个环境一张卡，每行一个内容：类型标签、地址或主机、Web / 后端账号摘要），搜索、按类型筛选、统计；详情页（每个内容的地址与账号、显示 / 复制密码、版本历史、备注）；编辑表单（环境信息 + 环境内容列表，每项可选类型、填字段、删除，「添加内容」追加）。
- **跳转**：地址栏 `↗` 系统浏览器打开，`⊡` 应用内浏览器打开，`⧉` 复制地址；服务器 `⧉` 复制登录命令（`ssh user@host -p port` / `mstsc /v:host`）。
- **右侧栏页签**：紧凑卡片，点击「完整页面」跳到整页。
- **会话标题栏「环境」按钮**：直接打开整页。
- 适配浅色 / 深色主题（使用 DSH `--dsw-*` 主题变量，并对低对比度的链接 / 次要文字 / 警告色做了 WCAG AA 校正）。

## 在对话中使用

| 你可以说 | 背后调用 |
| --- | --- |
| 「列出所有环境」 | `env_list` |
| 「看看 prod 环境详情」 | `env_get { id: "prod" }` |
| 「新建环境 demo，名称 演示」 | `env_save { id, name }` |
| 「给 demo 加一个 DNS 服务器 192.168.1.53」 | `env_component_set { id: "demo", type: "server", host: "192.168.1.53", service: "DNS" }` |
| 「把 demo 的管理面地址改成 https://admin.demo.com，Web 密码 123」 | `env_component_set { id: "demo", key: "admin", url, webPassword }` |
| 「demo 增加第二个业务面」 | `env_component_set { id: "demo", type: "business", url }` |
| 「删掉 demo 的租户面」 | `env_component_remove { id: "demo", key: "tenant" }` |
| 「默认后端账号改成 svc」 | `env_settings { backendUsername: "svc" }` |
| 「打开 prod 的管理面」 | `env_open { id: "prod", component: "admin" }` → 返回可点击链接 / 登录命令 |
| `/env`、`/env prod`、`/env prod --reveal` | 斜杠命令（`--reveal` 才显示明文密码） |

参数语义：省略 = 保持不变，空字符串 = 清除 / 恢复默认；`env_component_set` 带 `key` = 修改该内容，不带 `key` 带 `type` = 新增。

### 扩展内容类型

在插件配置里追加类型（`category` 决定字段与账号规则：`web` = 地址 + Web 登录 + 后端账号；`server` = 主机 + 系统账号）：

```yaml
extraTypes:
  - key: bastion
    label: 堡垒机
    category: server
  - key: report
    label: 报表系统
    category: web
```

`key` 需满足 `^[a-z][a-z0-9-]*$`，不能与内置类型重名。配置后对话工具与界面（类型下拉框）立即可用。

## 数据存储

- 环境记录：DSH storage-domain 单元 `envmanager`（JSON 文件，桌面版位于 `<profile>/../storages/envmanager.json`），结构 `{ id, name, version, tags, note, components: [{ key, type, name?, url? | host?, port?, access?, consoleUrl?, service?, webUsername?, backendUsername?, serverUsername? }], history, createdAt, updatedAt }`。
- 密码：credentials 记录 `envmanager/<环境标识>`，`{ components: { [key]: { webPassword?, backendPassword?, serverPassword? } } }`；默认密码在 `envmanager/defaults`。
- 迁移：1.x 版本的「面」模型 / `kind: server` 记录与密码在读取时自动转换为内容列表，保存后写回新结构；凭据迁移无需手动处理。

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

界面预览（真实主题 CSS + 模拟数据）：见 `.test/deps/README.md`，打开 `.test/preview/index.html?view=page|detail|edit|new|panel|card|settings&theme=light|dark`。

目录：`index.js`（Host：工具、命令、HTTP 接口、存储）、`client.js`（界面）、`locale/`、`icon.svg`、`docs/DETAIL.md`。

## License

MIT

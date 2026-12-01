/**
 * dsh-env-manager — Host half.
 *
 * 环境管理插件：
 *  - 环境分两类（kind）：
 *      web    应用/系统：业务面(business，必需)、管理面(admin，必需)、租户面(tenant，可选)；
 *             每个面都有两套账号：Web 登录账号（默认 admin）与后端账号（默认 sopuser）；
 *             管理面 Web 密码必填；业务面 / 租户面 Web 密码留空则与管理面一致；
 *             后端密码留空则取「默认后端密码」（可在设置中配置），再回退到管理面 Web 密码；
 *      server 单机服务器（如 DNS / 文件服务器）：只有主机地址（IP / 域名，可选端口）、
 *             登录方式（SSH / 远程桌面 / Web 控制台）、服务说明，以及一套系统账号（默认 root，密码可选）；
 *  - 版本管理：`version` 字段 + 版本历史 `history[]`（版本变化时旧版本入历史）；
 *  - 用户名随环境元数据存于 storageDomain（domain `envmanager` / table `envs`），
 *    密码存 credentials（grant record，key = `envmanager/<envId>`），不进入插件配置，也不进入会话；
 *    默认账号存 table `settings`，默认密码存 credentials `envmanager/defaults`；
 *  - 对外：Agent 工具 env_list / env_get / env_save / env_delete / env_open / env_settings，
 *    斜杠命令 `/env [id]`，HTTP 前缀路由 `/api/env-manager`（GUI 面板使用）。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'

export const name = 'env-manager'
export const inject = ['tools', 'storageDomain', 'credentials']

/** Client 面板调用的 HTTP 前缀（经 `connection.requestRejection` 做 Host/Origin/登录校验；旧版本退回自带围栏）。 */
export const API_PREFIX = '/api/env-manager'
const CREDENTIAL_SCOPE = 'envmanager'
const DEFAULTS_KEY = 'defaults'
const SETTINGS_KEY = 'default'
/** 与 credential key 分段语法一致：小写字母开头，仅小写字母 / 数字 / 连字符。 */
const ID_RE = /^[a-z][a-z0-9-]*$/
const MAX_ID_LENGTH = 64
const MAX_HISTORY = 50
const MAX_BODY_BYTES = 1024 * 1024

const PLANE_KEYS = ['business', 'admin', 'tenant']
const PLANE_LABELS = { business: '业务面', admin: '管理面', tenant: '租户面' }
const ACCOUNT_KINDS = { web: 'Web', backend: 'Backend' }
/** 环境类型：web = 应用/系统（有三个面）；server = 单机服务器（只有主机地址）。 */
export const ENV_KINDS = ['web', 'server']
export const ENV_KIND_LABELS = { web: '应用/系统', server: '服务器' }
/** 服务器登录方式。 */
export const SERVER_ACCESS_KEYS = ['ssh', 'rdp', 'web', 'other']
export const SERVER_ACCESS_LABELS = { ssh: 'SSH', rdp: '远程桌面', web: 'Web 控制台', other: '其他' }
/** 合法主机地址：IPv4 / 域名 / 带方括号的 IPv6；不允许协议、路径、空白。 */
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])$/

/** 内置默认账号（可在「设置」中覆盖）。 */
export const DEFAULT_SETTINGS = Object.freeze({ webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root' })

/** 带 HTTP 状态码的业务错误；工具侧表现为普通错误结果。 */
export class EnvError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'EnvError'
    this.code = code
    this.status = status
  }
}

// ---------------------------------------------------------------------------
// 数据模型（zod：storageDomain 的记录 schema）
// ---------------------------------------------------------------------------

const historyEntrySchema = z.object({
  version: z.string(),
  note: z.string().optional(),
  at: z.string(),
}).strict()

/**
 * 环境记录（v3）。只保存「自定义」的用户名；留空时读取阶段按默认规则解析。
 * kind=server 时只有 host / port / access / consoleUrl / service / serverUsername；
 * adminUrl / loginUsername / adminUsername 对旧版（v1）记录保持可选，读取时兼容、下次保存时迁移。
 */
export const envSchema = z.object({
  id: z.string().min(1).max(MAX_ID_LENGTH),
  name: z.string().min(1),
  kind: z.enum(['web', 'server']).default('web'),
  version: z.string(),
  businessUrl: z.string().min(1).optional(),
  adminUrl: z.string().min(1).optional(),
  tenantUrl: z.string().min(1).optional(),
  businessWebUsername: z.string().optional(),
  adminWebUsername: z.string().optional(),
  tenantWebUsername: z.string().optional(),
  businessBackendUsername: z.string().optional(),
  adminBackendUsername: z.string().optional(),
  tenantBackendUsername: z.string().optional(),
  loginUsername: z.string().optional(),
  adminUsername: z.string().optional(),
  host: z.string().min(1).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  access: z.enum(['ssh', 'rdp', 'web', 'other']).optional(),
  consoleUrl: z.string().min(1).optional(),
  service: z.string().optional(),
  serverUsername: z.string().optional(),
  note: z.string().optional(),
  tags: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
  history: z.array(historyEntrySchema).default([]),
}).strict()

export const settingsSchema = z.object({
  webUsername: z.string().min(1),
  backendUsername: z.string().min(1),
  serverUsername: z.string().min(1).optional(),
}).strict()

export const envDomain = defineDomain({
  name: 'envmanager',
  version: 3,
  compatibleVersions: [1, 2],
  tables: {
    envs: domainTable(envSchema),
    settings: domainTable(settingsSchema),
  },
})

// ---------------------------------------------------------------------------
// 纯函数（便于单测）
// ---------------------------------------------------------------------------

/** 把任意输入归一化为合法环境 ID；无法归一化时抛 EnvError。 */
export function slugifyId(raw) {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!ID_RE.test(s) || s.length > MAX_ID_LENGTH) {
    throw new EnvError(
      'env/invalid-id',
      `无法从 ${JSON.stringify(raw)} 生成环境 ID：需小写字母开头，仅含小写字母、数字、连字符，且不超过 ${MAX_ID_LENGTH} 个字符（示例：dev、test、uat、prod）。`,
    )
  }
  return s
}

/** 去掉值为 undefined 的键，保证存储 / 序列化形状稳定。 */
export function compact(obj) {
  const out = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value
  }
  return out
}

function cleanOptional(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function isHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function parseTags(raw) {
  if (raw === undefined) return undefined
  const list = Array.isArray(raw) ? raw : String(raw).split(/[,，\n]/)
  return [...new Set(list.map((item) => String(item).trim()).filter(Boolean))]
}

/** 旧版（v1）用户名 → v2 字段：loginUsername 用于业务面 / 租户面 Web，adminUsername 用于管理面 Web。 */
function legacyUsernames(current) {
  if (!current) return {}
  const login = cleanOptional(current.loginUsername)
  const admin = cleanOptional(current.adminUsername)
  return compact({
    businessWeb: login,
    tenantWeb: login,
    adminWeb: admin,
  })
}

/** 环境类型；旧记录没有 kind，视为 web。 */
export function envKind(env) {
  return env?.kind === 'server' ? 'server' : 'web'
}

/**
 * 归一化服务器主机地址：允许 `host:port`（非 IPv6 字面量）拆成 host + port；去掉空白与方括号外的不合法字符。
 * 返回 { host, port }；不合法时抛 EnvError('env/invalid-host')。
 */
export function normalizeHost(raw) {
  const text = String(raw ?? '').trim()
  if (!text) throw new EnvError('env/invalid-host', '主机地址不能为空。')
  let host = text
  let port
  const v6 = text.match(/^\[([0-9A-Fa-f:.]+)\](?::(\d{1,5}))?$/)
  if (v6) {
    host = `[${v6[1]}]`
    port = v6[2] ? Number(v6[2]) : undefined
  } else {
    const withPort = text.match(/^(.+):(\d{1,5})$/)
    if (withPort && !withPort[1].includes(':')) {
      host = withPort[1]
      port = Number(withPort[2])
    }
  }
  if (!HOST_RE.test(host)) {
    throw new EnvError(
      'env/invalid-host',
      `主机地址 ${JSON.stringify(raw)} 不合法：只填 IP 或域名（IPv6 用方括号，如 [::1]），不含协议、路径；端口请用 port 字段，Web 控制台请用 consoleUrl。`,
    )
  }
  if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) {
    throw new EnvError('env/invalid-port', `端口 ${port} 不在 1–65535 范围内。`)
  }
  return port === undefined ? { host } : { host, port }
}

/**
 * 由「当前环境 + 保存输入」计算下一版本的环境记录（纯函数）。
 * 语义：省略 = 保持不变；空字符串 "" = 清空（必填字段清空会报错）。
 * 只处理元数据（地址、用户名、版本、备注、标签）；密码由 store 写入 credentials。
 */
export function computeNextEnv(current, input, now = new Date().toISOString()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new EnvError('env/invalid-input', '保存内容必须是对象。')
  }
  const id = slugifyId(input.id ?? current?.id)
  // input[key] === undefined → 保持；否则取清洗后的值（可能为 undefined = 清空）
  const set = (key, fallback) => (input[key] === undefined ? fallback : cleanOptional(input[key]))

  const name = set('name', current?.name)
  if (!name) throw new EnvError('env/missing-field', '新建环境必须提供 name（环境名称）。')
  const kindRaw = input.kind ?? current?.kind ?? 'web'
  const kind = typeof kindRaw === 'string' ? kindRaw.trim().toLowerCase() : ''
  if (!ENV_KINDS.includes(kind)) {
    throw new EnvError('env/invalid-kind', `kind 只能是 web（应用/系统）或 server（单机服务器），收到：${JSON.stringify(kindRaw)}`)
  }

  const version = set('version', current?.version) ?? ''
  const tags = input.tags === undefined ? (current?.tags ?? []) : (parseTags(input.tags) ?? [])

  const history = [...(current?.history ?? [])]
  if (current && version !== current.version) {
    const entry = compact({ version: current.version, note: cleanOptional(input.changeNote) })
    history.unshift({ ...entry, at: now })
    if (history.length > MAX_HISTORY) history.length = MAX_HISTORY
  }

  const common = {
    id,
    name,
    kind,
    version,
    note: set('note', current?.note),
    tags,
    history,
    createdAt: current?.createdAt ?? now,
    updatedAt: now,
  }

  if (kind === 'server') {
    const hostRaw = set('host', current?.host)
    if (!hostRaw) throw new EnvError('env/missing-field', '服务器类型的环境必须提供 host（主机地址：IP 或域名）。')
    const normalized = normalizeHost(hostRaw)
    let port = input.port === undefined ? normalized.port ?? current?.port : typeof input.port === 'number' ? input.port : cleanOptional(input.port)
    if (port !== undefined) {
      port = Number(String(port).trim())
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new EnvError('env/invalid-port', `端口 ${JSON.stringify(input.port)} 不在 1–65535 范围内。`)
    }
    const consoleUrl = set('consoleUrl', current?.consoleUrl)
    if (consoleUrl !== undefined && !isHttpUrl(consoleUrl)) {
      throw new EnvError('env/invalid-url', `consoleUrl 必须是 http(s) 地址，收到：${consoleUrl}`)
    }
    const accessRaw = set('access', current?.access) ?? (consoleUrl ? 'web' : 'ssh')
    const access = typeof accessRaw === 'string' ? accessRaw.trim().toLowerCase() : ''
    if (!SERVER_ACCESS_KEYS.includes(access)) {
      throw new EnvError('env/invalid-access', `access 只能是 ${SERVER_ACCESS_KEYS.join(' / ')}，收到：${JSON.stringify(accessRaw)}`)
    }
    const env = compact({
      ...common,
      ...normalized,
      port,
      access,
      consoleUrl,
      service: set('service', current?.service),
      serverUsername: set('serverUsername', current?.serverUsername) ?? undefined,
    })
    envSchema.parse(env) // 落盘前 fail loud
    return env
  }

  const businessUrl = set('businessUrl', current?.businessUrl)
  if (!businessUrl) throw new EnvError('env/missing-field', '应用/系统类型的环境必须提供 businessUrl（业务面地址）；没有业务面的单机服务器请用 kind=server。')
  const adminUrl = set('adminUrl', current?.adminUrl)
  if (!adminUrl) throw new EnvError('env/missing-field', '应用/系统类型的环境必须提供 adminUrl（管理面地址）。')
  const tenantUrl = set('tenantUrl', current?.tenantUrl)
  for (const [field, value] of [['businessUrl', businessUrl], ['adminUrl', adminUrl], ['tenantUrl', tenantUrl]]) {
    if (value !== undefined && !isHttpUrl(value)) {
      throw new EnvError('env/invalid-url', `${field} 必须是 http(s) 地址，收到：${value}`)
    }
  }

  // 用户名：每面每类账号独立；旧字段（仅 Web）作为回退；租户面不存在时不保留其账号字段
  const legacy = legacyUsernames(current)
  const username = (plane, kindOfAccount) => {
    const key = `${plane}${kindOfAccount}Username`
    const fallback = current?.[key] ?? (kindOfAccount === 'Web' ? legacy[`${plane}Web`] : undefined)
    return set(key, fallback) ?? undefined
  }
  const usernames = {}
  for (const plane of PLANE_KEYS) {
    if (plane === 'tenant' && !tenantUrl) continue
    for (const kindOfAccount of ['Web', 'Backend']) usernames[`${plane}${kindOfAccount}Username`] = username(plane, kindOfAccount)
  }

  const env = compact({
    ...common,
    businessUrl,
    adminUrl,
    tenantUrl,
    ...usernames,
  })
  envSchema.parse(env) // 落盘前 fail loud
  return env
}

/** 密码字段：每面每类账号一个键；服务器一个键；输入用 '' 表示清除，undefined 表示不动。 */
export const PASSWORD_FIELDS = {
  adminWebPassword: ['web', 'admin'],
  businessWebPassword: ['web', 'business'],
  tenantWebPassword: ['web', 'tenant'],
  adminBackendPassword: ['backend', 'admin'],
  businessBackendPassword: ['backend', 'business'],
  tenantBackendPassword: ['backend', 'tenant'],
  serverPassword: ['server', 'password'],
}
const WEB_SECRET_KEYS = ['web.admin', 'web.business', 'web.tenant', 'backend.admin', 'backend.business', 'backend.tenant']
const SERVER_SECRET_KEY = 'server.password'

/**
 * 校验密码输入并计算密码补丁。
 * 规则：应用/系统：管理面 Web 密码必填（新建必须提供；更新时不能清空）；其余密码可省略（继承）或清空（恢复默认）。
 *       租户面不存在时丢弃其密码补丁。服务器：密码可选。类型切换时清空不再适用的密码。
 * nextEnv 为 computeNextEnv 的结果。
 */
export function computeSecretsPatch(current, input, nextEnv) {
  const patch = {}
  for (const [field, path] of Object.entries(PASSWORD_FIELDS)) {
    const value = input[field]
    if (value === undefined) continue
    const text = typeof value === 'string' ? value : String(value)
    patch[path.join('.')] = text // '' = 清除
  }
  const kind = envKind(nextEnv)
  const previousKind = envKind(current)
  if (kind === 'web') {
    if (previousKind === 'server') delete patch[SERVER_SECRET_KEY]
    if (!current && !patch['web.admin']) {
      throw new EnvError('env/admin-password-required', '新建应用/系统类型的环境必须提供 adminWebPassword（管理面 Web 登录密码）。')
    }
    if (current && previousKind === 'server' && !patch['web.admin']) {
      throw new EnvError('env/admin-password-required', '把服务器切换为应用/系统类型时必须提供 adminWebPassword（管理面 Web 登录密码）。')
    }
    if (patch['web.admin'] === '') {
      throw new EnvError('env/admin-password-required', '管理面 Web 登录密码为必填项，不能清空。')
    }
    if (nextEnv && !nextEnv.tenantUrl) {
      delete patch['web.tenant']
      delete patch['backend.tenant']
    }
    if (previousKind === 'server') patch[SERVER_SECRET_KEY] = '' // 切换：丢弃服务器密码
    return patch
  }
  // 服务器：没有各面账号，密码可选
  for (const key of WEB_SECRET_KEYS) {
    delete patch[key]
    if (current && previousKind === 'web') patch[key] = '' // 切换：清空所有面的密码
  }
  return patch
}

/** 把 credentials 中的 payload 归一化为 v3 形状 `{ web:{...}, backend:{...}, server:{...} }`，兼容旧版 `{ loginPassword, adminPassword }`。 */
export function normalizeSecrets(payload) {
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
  const web = p.web && typeof p.web === 'object' ? { ...p.web } : {}
  const backend = p.backend && typeof p.backend === 'object' ? { ...p.backend } : {}
  const server = p.server && typeof p.server === 'object' ? { ...p.server } : {}
  if (typeof p.adminPassword === 'string' && p.adminPassword && !web.admin) web.admin = p.adminPassword
  if (typeof p.loginPassword === 'string' && p.loginPassword && !web.business) web.business = p.loginPassword
  const pick = (obj, keys) => {
    const out = {}
    for (const key of keys) {
      const value = typeof obj[key] === 'string' ? obj[key].trim() : ''
      if (value) out[key] = value
    }
    return out
  }
  return { web: pick(web, PLANE_KEYS), backend: pick(backend, PLANE_KEYS), server: pick(server, ['password']) }
}

function makeAccount(username, usernameSource, password, passwordSource, reveal) {
  const value = { username, usernameSource, hasPassword: Boolean(password), passwordSource }
  if (reveal) value.password = password ?? null
  return value
}

/**
 * 解析服务器的「生效账号」：用户名取自定义值或默认服务器账号；密码取自定义值 → 默认服务器密码（设置）。
 */
export function resolveServerAccount(env, secrets, settings = DEFAULT_SETTINGS, defaults = {}, reveal = false) {
  const sec = normalizeSecrets(secrets)
  const serverDefault = settings?.serverUsername || DEFAULT_SETTINGS.serverUsername
  const own = cleanOptional(env.serverUsername)
  const password = sec.server.password
  const defaultPassword = typeof defaults.serverPassword === 'string' && defaults.serverPassword ? defaults.serverPassword : undefined
  return makeAccount(own || serverDefault, own ? 'custom' : 'default', password || defaultPassword, password ? 'custom' : defaultPassword ? 'config' : 'none', reveal)
}

/**
 * 解析每个面的「生效账号」：用户名取自定义值或默认值；Web 密码取自定义值，业务面 / 租户面回退到管理面；
 * 后端密码取自定义值 → 默认后端密码（设置）→ 管理面 Web 密码。
 */
export function resolveAccounts(env, secrets, settings = DEFAULT_SETTINGS, defaults = {}, reveal = false) {
  const sec = normalizeSecrets(secrets)
  const webDefault = settings?.webUsername || DEFAULT_SETTINGS.webUsername
  const backendDefault = settings?.backendUsername || DEFAULT_SETTINGS.backendUsername
  const out = {}
  const account = makeAccount
  for (const plane of PLANE_KEYS) {
    const url = env[`${plane}Url`]
    if (!url) continue
    // 旧版记录：loginUsername = 业务面 / 租户面 Web 账号，adminUsername = 管理面 Web 账号
    const legacyWeb = cleanOptional(plane === 'admin' ? env.adminUsername : env.loginUsername)
    const webOwn = cleanOptional(env[`${plane}WebUsername`]) || legacyWeb || undefined
    const webPassword = sec.web[plane]
    const webInherited = plane === 'admin' ? undefined : sec.web.admin
    const backendOwn = cleanOptional(env[`${plane}BackendUsername`])
    const backendPassword = sec.backend[plane]
    const defaultBackendPassword = typeof defaults.backendPassword === 'string' && defaults.backendPassword ? defaults.backendPassword : undefined
    const backendInherited = sec.web.admin
    out[plane] = {
      url,
      label: PLANE_LABELS[plane],
      web: account(webOwn || webDefault, webOwn ? 'custom' : 'default', webPassword || webInherited, webPassword ? 'custom' : webInherited ? 'admin' : 'none', reveal),
      backend: account(
        backendOwn || backendDefault,
        backendOwn ? 'custom' : 'default',
        backendPassword || defaultBackendPassword || backendInherited,
        backendPassword ? 'custom' : defaultBackendPassword ? 'config' : backendInherited ? 'admin' : 'none',
        reveal,
      ),
    }
  }
  return out
}

/** 对外视图：合并环境元数据、默认设置与密码状态；reveal=true 时带明文（生效）密码。 */
export function viewOf(env, secrets, settings = DEFAULT_SETTINGS, defaults = {}, reveal = false) {
  const kind = envKind(env)
  const base = {
    id: env.id,
    name: env.name,
    kind,
    kindLabel: ENV_KIND_LABELS[kind],
    version: env.version,
    note: env.note,
    tags: env.tags ?? [],
    versionHistory: env.history ?? [],
    createdAt: env.createdAt,
    updatedAt: env.updatedAt,
  }
  if (kind === 'server') {
    return compact({
      ...base,
      server: compact({
        host: env.host,
        port: env.port,
        access: env.access,
        accessLabel: SERVER_ACCESS_LABELS[env.access] ?? env.access,
        consoleUrl: env.consoleUrl,
        service: env.service,
        account: resolveServerAccount(env, secrets, settings, defaults, reveal),
      }),
    })
  }
  const planes = resolveAccounts(env, secrets, settings, defaults, reveal)
  const adminWeb = planes.admin?.web
  return compact({ ...base, planes, missingAdminPassword: adminWeb ? !adminWeb.hasPassword : true })
}

/** 仅提取账号（供 /env --reveal 与 GET /secrets 使用）。 */
export function accountsOf(view) {
  if (view.kind === 'server') {
    const { username, password, passwordSource } = view.server.account
    return { server: { username, password: password ?? null, source: passwordSource } }
  }
  const out = { web: {}, backend: {} }
  for (const [plane, info] of Object.entries(view.planes || {})) {
    for (const kind of Object.keys(ACCOUNT_KINDS)) {
      const account = info[kind]
      out[kind][plane] = { username: account.username, password: account.password ?? null, source: account.passwordSource }
    }
  }
  return out
}

/** 服务器的登录命令（供复制 / 提示）：SSH → `ssh user@host -p port`；远程桌面 → `mstsc /v:host`；Web 控制台 → 控制台地址。 */
export function serverLoginCommand(view) {
  const { host, port, access, account } = view.server
  const bare = String(host).replace(/^\[|\]$/g, '') // IPv6 存储时带方括号，命令里去掉
  if (access === 'rdp') return `mstsc /v:${bare}${port && port !== 3389 ? `:${port}` : ''}`
  if (access === 'web') return view.server.consoleUrl || ''
  if (access === 'other') return ''
  return `ssh ${account.username}@${bare}${port && port !== 22 ? ` -p ${port}` : ''}`
}

// ---------------------------------------------------------------------------
// Store：storageDomain（元数据 + 设置）+ credentials（密码）
// ---------------------------------------------------------------------------

export function createStore(ctx) {
  let domainPromise
  let disposed = false
  ctx.effect(() => () => { disposed = true }, 'env-manager: store')

  const secretsKey = (id) => credentialKey(CREDENTIAL_SCOPE, id)
  const defaultsKey = () => credentialKey(CREDENTIAL_SCOPE, DEFAULTS_KEY)

  async function domain() {
    if (!domainPromise) {
      domainPromise = (async () => {
        const opened = await ctx.storageDomain.open(envDomain)
        if (disposed) {
          await opened.close()
          throw new EnvError('env/disposed', '环境管理插件已卸载。', 503)
        }
        ctx.effect(() => () => opened.close(), 'env-manager: close domain')
        return opened
      })().catch((error) => {
        domainPromise = undefined
        throw error
      })
    }
    return domainPromise
  }

  async function table(name) {
    const d = await domain()
    return d.table(name)
  }

  async function readSecrets(id) {
    const record = await ctx.credentials.readRecord(secretsKey(id))
    return normalizeSecrets(record && record.kind === 'grant' ? record.payload : undefined)
  }

  /**
   * patch 形如 `{ 'web.admin': 'x', 'backend.business': '' }`：'' = 删除该键，其余 = 写入。
   * 写入时顺带把旧版 payload 迁移为 v2 形状。
   */
  async function writeSecrets(id, patch) {
    const keys = Object.keys(patch)
    if (keys.length === 0) return
    await ctx.credentials.modifyRecord(secretsKey(id), async (current) => {
      const hasValue = Object.values(patch).some(Boolean)
      if (!current && !hasValue) return undefined // 只有删除、且记录不存在：无需创建
      const next = normalizeSecrets(current && current.kind === 'grant' ? current.payload : undefined)
      for (const [path, value] of Object.entries(patch)) {
        const [kind, plane] = path.split('.')
        if (value) next[kind][plane] = value
        else delete next[kind][plane]
      }
      return { kind: 'grant', payload: next }
    })
  }

  async function readDefaults() {
    const record = await ctx.credentials.readRecord(defaultsKey())
    const payload = record && record.kind === 'grant' && record.payload && typeof record.payload === 'object' ? record.payload : {}
    const pick = (key) => (typeof payload[key] === 'string' && payload[key] ? payload[key] : undefined)
    return compact({ backendPassword: pick('backendPassword'), serverPassword: pick('serverPassword') })
  }

  async function getSettings() {
    const t = await table('settings')
    const stored = t.get(SETTINGS_KEY)
    return {
      webUsername: stored?.webUsername || DEFAULT_SETTINGS.webUsername,
      backendUsername: stored?.backendUsername || DEFAULT_SETTINGS.backendUsername,
      serverUsername: stored?.serverUsername || DEFAULT_SETTINGS.serverUsername,
    }
  }

  async function viewSettings() {
    const [settings, defaults] = await Promise.all([getSettings(), readDefaults()])
    return {
      ...settings,
      hasDefaultBackendPassword: Boolean(defaults.backendPassword),
      hasDefaultServerPassword: Boolean(defaults.serverPassword),
    }
  }

  async function saveSettings(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new EnvError('env/invalid-input', '设置内容必须是对象。')
    }
    const t = await table('settings')
    const current = await getSettings()
    const pick = (key) => {
      if (input[key] === undefined) return current[key]
      const value = cleanOptional(input[key])
      return value || DEFAULT_SETTINGS[key]
    }
    const next = { webUsername: pick('webUsername'), backendUsername: pick('backendUsername'), serverUsername: pick('serverUsername') }
    settingsSchema.parse(next)
    await t.put(SETTINGS_KEY, next)
    if (input.backendPassword !== undefined || input.serverPassword !== undefined) {
      const defaults = await readDefaults()
      for (const key of ['backendPassword', 'serverPassword']) {
        if (input[key] === undefined) continue
        const value = typeof input[key] === 'string' ? input[key].trim() : ''
        if (value) defaults[key] = value
        else delete defaults[key]
      }
      const entries = Object.entries(defaults)
      if (entries.length) {
        await ctx.credentials.modifyRecord(defaultsKey(), async () => ({ kind: 'grant', payload: Object.fromEntries(entries) }))
      } else {
        await ctx.credentials.deleteRecord(defaultsKey())
      }
    }
    return viewSettings()
  }

  async function resolveId(raw) {
    const t = await table('envs')
    const key = String(raw ?? '').trim()
    if (t.get(key) !== undefined) return key
    let slug = key
    try { slug = slugifyId(key) } catch { /* keep raw */ }
    if (t.get(slug) !== undefined) return slug
    throw new EnvError('env/not-found', `未找到环境 ${JSON.stringify(raw)}。可先用 env_list 查看全部环境。`, 404)
  }

  async function list({ reveal = false } = {}) {
    const [t, settings, defaults] = await Promise.all([table('envs'), getSettings(), readDefaults()])
    const envs = [...t.entries()].map(([, env]) => env)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id))
    const result = []
    for (const env of envs) result.push(viewOf(env, await readSecrets(env.id), settings, defaults, reveal))
    return result
  }

  async function get(rawId, { reveal = false } = {}) {
    const t = await table('envs')
    const id = await resolveId(rawId)
    const env = t.get(id)
    if (!env) throw new EnvError('env/not-found', `未找到环境 ${JSON.stringify(rawId)}。`, 404)
    const [settings, defaults] = await Promise.all([getSettings(), readDefaults()])
    return viewOf(env, await readSecrets(id), settings, defaults, reveal)
  }

  /** 生效账号（含明文密码与来源），供 --reveal / GET secrets。 */
  async function secrets(rawId) {
    const view = await get(rawId, { reveal: true })
    return accountsOf(view)
  }

  async function save(input) {
    const t = await table('envs')
    const id = slugifyId(input?.id)
    const current = t.get(id)
    const env = computeNextEnv(current, input)
    if (env.id !== id) throw new EnvError('env/invalid-id', `不允许通过保存修改环境 ID（${id} → ${env.id}）。`)
    const patch = computeSecretsPatch(current, input, env)
    // 先写密码再写记录：中断时最多留下一条无记录的凭据（无害），不会出现「记录存在但密码缺失」
    await writeSecrets(id, patch)
    await t.put(id, env)
    const [settings, defaults] = await Promise.all([getSettings(), readDefaults()])
    return { env: viewOf(env, await readSecrets(id), settings, defaults, false), created: current === undefined }
  }

  async function remove(rawId) {
    const t = await table('envs')
    const id = await resolveId(rawId)
    await t.delete(id)
    await ctx.credentials.deleteRecord(secretsKey(id))
    return id
  }

  return { ready: () => domain(), list, get, secrets, save, remove, getSettings, viewSettings, saveSettings }
}

// ---------------------------------------------------------------------------
// Agent 工具
// ---------------------------------------------------------------------------

const textOutput = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }
const toJson = (value) => JSON.stringify(value, null, 2)
const str = (description, extra = {}) => ({ type: 'string', description, ...extra })
const SECRET_KEYS = /password$/i
const maskSecrets = (args) => Object.fromEntries(Object.entries(args ?? {}).map(([key, value]) => [key, SECRET_KEYS.test(key) && value ? '***' : value]))
const accountSummary = (account) => `${account.username}${account.hasPassword ? '（密码已保存）' : '（未设密码）'}`

function registerTools(ctx, store) {
  const register = (tool) => ctx.effect(() => ctx.tools.register(defineTool(tool)), `env-manager: tool ${tool.name}`)

  register({
    name: 'env_list',
    description: '列出全部已登记的环境（不含密码）。kind=web 的环境（应用/系统）包含业务面 / 管理面 / 租户面地址，以及每个面的 Web 登录账号与后端账号；kind=server 的环境（单机服务器）包含主机地址、端口、登录方式、Web 控制台地址与系统账号。密码仅标记是否已配置（hasPassword）与来源（passwordSource）。需要明文密码时用 env_get 并设置 revealSecrets=true。',
    parameters: {},
    output: textOutput,
    async execute() {
      return toJson({ envs: await store.list(), settings: await store.viewSettings() })
    },
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', title: 'env_list', kind: 'read' }),
  })

  register({
    name: 'env_get',
    description: '查看一个环境的详情：应用/系统（kind=web）返回地址、每个面的 Web 登录账号与后端账号；服务器（kind=server）返回主机、端口、登录方式、Web 控制台地址与系统账号；以及版本历史、默认账号设置。默认隐藏密码；revealSecrets=true 时返回生效的明文密码（仅在用户明确需要时使用）。',
    parameters: {
      id: str('环境 ID（如 dev、test、prod）。', { required: true }),
      revealSecrets: { type: 'boolean', description: '是否返回明文密码，默认 false。' },
    },
    output: textOutput,
    async execute(args) {
      const [env, settings] = await Promise.all([store.get(args.id, { reveal: args.revealSecrets === true }), store.viewSettings()])
      return toJson({ env, settings })
    },
    isConcurrencySafe: () => true,
    presentCall: (args) => ({ card: 'generic', title: `env_get ${args.id}`, kind: args.revealSecrets ? 'other' : 'read' }),
  })

  register({
    name: 'env_save',
    description: [
      '新建或更新一个环境（按 id 判断：不存在则新建，存在则更新）。环境分两类：',
      'kind=web（应用/系统，默认）：业务面与管理面地址必填，租户面可选；每个面都有 Web 登录账号与后端账号——Web 用户名默认 admin，后端用户名默认 sopuser（可用 env_settings 修改默认值）；管理面 Web 密码必填；业务面 / 租户面 Web 密码留空则与管理面一致；后端密码留空则取默认后端密码，再回退到管理面 Web 密码。',
      'kind=server（单机服务器，如 DNS / 数据库 / 跳板机）：只需 host（IP 或域名，可写 host:port）；可选 port、access（ssh / rdp / web / other，默认 ssh，填了 consoleUrl 则默认 web）、consoleUrl（Web 控制台地址）、service（服务说明）；系统账号默认 root（可改），密码可选（留空 = 默认服务器密码）。',
      '字段省略 = 保持不变，传空字符串 "" = 清除并恢复默认（必填项不能清除）。版本号变化时旧版本自动记入版本历史。',
    ].join(''),
    parameters: {
      id: str('环境唯一 ID：小写字母开头，仅小写字母 / 数字 / 连字符（如 dev、test、uat、prod）。', { required: true }),
      name: str('环境名称（新建必填，如「开发环境」）。'),
      kind: str('环境类型：web（应用/系统，默认）或 server（单机服务器）。', { enum: ['web', 'server'] }),
      version: str('版本号（如 v1.2.0、2024.06）。更新时若与当前版本不同，旧版本记入版本历史。'),
      changeNote: str('版本变更说明，仅在版本号变化时记入历史。'),
      host: str('[server] 主机地址：IP 或域名（如 192.168.1.53、dns.example.com、[::1]），可带端口 dns.example.com:22；不含协议和路径。'),
      port: { type: 'integer', description: '[server] 端口（1–65535，可选；SSH 默认 22，远程桌面默认 3389）。' },
      access: str('[server] 登录方式：ssh（默认）/ rdp（远程桌面）/ web（Web 控制台）/ other。', { enum: ['ssh', 'rdp', 'web', 'other'] }),
      consoleUrl: str('[server] Web 控制台地址（http/https，可选）。'),
      service: str('[server] 服务说明（如 DNS / DHCP、MySQL 主库）。'),
      serverUsername: str('[server] 系统登录账号（可选，默认 root）。'),
      serverPassword: str('[server] 系统账号密码（可选；留空 = 默认服务器密码，"" = 恢复默认）。'),
      businessUrl: str('[web] 业务面地址（http/https，必填）。'),
      adminUrl: str('[web] 管理面地址（http/https，必填）。'),
      tenantUrl: str('[web] 租户面地址（可选，不填表示没有租户面）。'),
      adminWebPassword: str('[web] 管理面 Web 登录密码（新建必填，之后不能清空）。'),
      businessWebPassword: str('[web] 业务面 Web 密码（可选；留空 = 与管理面一致，"" = 恢复与管理面一致）。'),
      tenantWebPassword: str('[web] 租户面 Web 密码（可选；留空 = 与管理面一致，"" = 恢复与管理面一致）。'),
      adminWebUsername: str('[web] 管理面 Web 用户名（可选，默认 admin）。'),
      businessWebUsername: str('[web] 业务面 Web 用户名（可选，默认 admin）。'),
      tenantWebUsername: str('[web] 租户面 Web 用户名（可选，默认 admin）。'),
      adminBackendPassword: str('[web] 管理面后端密码（可选；留空 = 默认后端密码 / 管理面 Web 密码）。'),
      businessBackendPassword: str('[web] 业务面后端密码（可选；留空 = 默认后端密码 / 管理面 Web 密码）。'),
      tenantBackendPassword: str('[web] 租户面后端密码（可选；留空 = 默认后端密码 / 管理面 Web 密码）。'),
      adminBackendUsername: str('[web] 管理面后端用户名（可选，默认 sopuser）。'),
      businessBackendUsername: str('[web] 业务面后端用户名（可选，默认 sopuser）。'),
      tenantBackendUsername: str('[web] 租户面后端用户名（可选，默认 sopuser）。'),
      note: str('备注。'),
      tags: str('标签，逗号分隔（整体替换）。'),
    },
    output: textOutput,
    async execute(args) {
      const { env, created } = await store.save(args)
      return toJson({ created, saved: env })
    },
    presentCall: (args) => ({ card: 'generic', title: `env_save ${args.id}`, kind: 'other', rawInput: maskSecrets(args) }),
  })

  register({
    name: 'env_settings',
    description: '查看或修改环境管理的默认账号设置：默认 Web 用户名（初始 admin）、默认后端用户名（初始 sopuser）、默认服务器账号（初始 root）、默认后端密码与默认服务器密码（初始未设置：后端密码回退到管理面 Web 密码，服务器密码不继承）。不传任何参数 = 只查看；传空字符串 "" = 恢复内置默认值 / 清除默认密码。',
    parameters: {
      webUsername: str('新的默认 Web 用户名（"" = 恢复 admin）。'),
      backendUsername: str('新的默认后端用户名（"" = 恢复 sopuser）。'),
      serverUsername: str('新的默认服务器账号（"" = 恢复 root）。'),
      backendPassword: str('新的默认后端密码（"" = 清除，回到与管理面 Web 密码一致）。'),
      serverPassword: str('新的默认服务器密码（"" = 清除，服务器将没有密码）。'),
    },
    output: textOutput,
    async execute(args) {
      const hasChange = ['webUsername', 'backendUsername', 'serverUsername', 'backendPassword', 'serverPassword'].some((key) => args[key] !== undefined)
      return toJson({ settings: hasChange ? await store.saveSettings(args) : await store.viewSettings() })
    },
    presentCall: (args) => ({ card: 'generic', title: 'env_settings', kind: args && Object.keys(args).length ? 'other' : 'read', rawInput: maskSecrets(args) }),
  })

  register({
    name: 'env_delete',
    description: '删除一个环境及其保存的账号密码（不可恢复，执行前应确认）。可通过 env_save 重新创建。',
    parameters: { id: str('环境 ID。', { required: true }) },
    output: textOutput,
    async execute(args) {
      return toJson({ deleted: await store.remove(args.id) })
    },
    presentCall: (args) => ({ card: 'generic', title: `env_delete ${args.id}`, kind: 'other' }),
  })

  register({
    name: 'env_open',
    description: '获取环境的跳转地址、登录命令与账号。应用/系统（kind=web）：plane 可选 business（业务面）/ admin（管理面）/ tenant（租户面）/ all（默认，未配置的租户面不输出）。服务器（kind=server）：返回主机、登录方式、可复制的登录命令（ssh … / mstsc …）、Web 控制台地址与系统账号；不要传 plane。在 DSH 右侧栏「环境管理」面板中可一键打开；聊天中直接输出地址也可点击跳转。',
    parameters: {
      id: str('环境 ID。', { required: true }),
      plane: str('[web] 要跳转的面；默认 all 返回全部已配置的面。服务器类型不要传。', { enum: ['business', 'admin', 'tenant', 'all'] }),
    },
    output: textOutput,
    async execute(args) {
      const env = await store.get(args.id)
      const plane = args.plane ?? 'all'
      const head = `环境 ${env.id}（${env.name}）${env.version ? ` 版本 ${env.version}` : ''}`
      if (env.kind === 'server') {
        if (plane !== 'all') throw new EnvError('env/plane-missing', `环境 ${env.id}（${env.name}）是服务器类型，没有业务面 / 管理面；请去掉 plane 参数。`)
        const { server } = env
        const lines = [
          `${head}  服务器`,
          `- 主机：${server.host}${server.port ? `:${server.port}` : ''}${server.service ? `  （${server.service}）` : ''}`,
          `- 登录方式：${server.accessLabel}`,
          `- 系统账号：${accountSummary(server.account)}`,
        ]
        if (server.consoleUrl) lines.push(`- Web 控制台：[${server.consoleUrl}](${server.consoleUrl})`)
        const command = serverLoginCommand(env)
        lines.push(command ? `- 登录命令：\`${command}\`` : server.access === 'rdp' ? `- 登录命令：在远程桌面客户端中打开 ${server.host}${server.port && server.port !== 3389 ? `:${server.port}` : ''}` : '- 登录方式：其他（未提供登录命令）')
        lines.push('', '提示：在 DSH「环境管理」面板中可一键打开 Web 控制台或复制登录命令；需要明文密码时用 env_get revealSecrets=true。')
        return lines.join('\n')
      }
      const wanted = plane === 'all' ? ['business', 'admin', 'tenant'] : [plane]
      if (plane !== 'all' && !env.planes[plane]) throw new EnvError('env/plane-missing', `环境 ${env.id}（${env.name}）未配置${PLANE_LABELS[plane]}地址。`)
      const lines = [head]
      for (const key of wanted) {
        const target = env.planes[key]
        // 租户面是可选项，未配置时不输出
        if (!target) continue
        lines.push(`- ${target.label}：[${target.url}](${target.url})  Web ${accountSummary(target.web)} ｜ 后端 ${accountSummary(target.backend)}`)
      }
      lines.push('', '提示：以上链接可直接点击跳转；在 DSH 右侧栏「环境管理」面板（会话标题栏「环境」按钮）中也可一键打开。需要明文密码时用 env_get revealSecrets=true。')
      return lines.join('\n')
    },
    isConcurrencySafe: () => true,
    presentCall: (args) => ({ card: 'generic', title: `env_open ${args.id}${args.plane ? ` (${args.plane})` : ''}`, kind: 'read' }),
  })
}

// ---------------------------------------------------------------------------
// /env 斜杠命令
// ---------------------------------------------------------------------------

function formatEnvLine(env) {
  const head = `- ${env.id}  ${env.name}${env.version ? `  [${env.version}]` : ''}`
  if (env.kind === 'server') {
    const { server } = env
    const parts = [`服务器  ${server.host}${server.port ? `:${server.port}` : ''}`, server.accessLabel]
    if (server.service) parts.push(server.service)
    parts.push(`系统账号 ${accountSummary(server.account)}`)
    if (server.consoleUrl) parts.push(server.consoleUrl)
    return [head, `    ${parts.join('  ')}`].join('\n')
  }
  const lines = [head]
  for (const key of PLANE_KEYS) {
    const plane = env.planes[key]
    if (!plane) continue
    lines.push(`    ${plane.label}：${plane.url}  Web ${accountSummary(plane.web)} ｜ 后端 ${accountSummary(plane.backend)}`)
  }
  if (env.missingAdminPassword) lines.push('    ⚠ 缺少管理面 Web 密码，请编辑补填')
  return lines.join('\n')
}

function formatEnvDetail(env, accounts) {
  const lines = [`环境 ${env.id}：${env.name}${env.version ? `（版本 ${env.version}）` : ''}`]
  if (env.kind === 'server') {
    const { server } = env
    const account = server.account
    lines.push(
      `主机：${server.host}${server.port ? `:${server.port}` : ''}`,
      `登录方式：${server.accessLabel}`,
      `服务：${server.service || '（未填写）'}`,
    )
    if (server.consoleUrl) lines.push(`Web 控制台：${server.consoleUrl}`)
    const username = `${account.username}${account.usernameSource === 'default' ? '（默认）' : ''}`
    const password = accounts
      ? `${accounts.server.password ?? '（未设置）'}${account.passwordSource === 'custom' ? '' : `（${SOURCE_LABELS[account.passwordSource]}）`}`
      : account.hasPassword ? `（已保存，${SOURCE_LABELS[account.passwordSource]}；用 /env ${env.id} --reveal 查看）` : '（未设置）'
    lines.push(`系统账号：${username}`, `密码：${password}`)
    const command = serverLoginCommand(env)
    if (command) lines.push(`登录命令：${command}`)
    return [...lines, ...formatEnvTail(env)].join('\n')
  }
  for (const key of PLANE_KEYS) {
    const plane = env.planes[key]
    if (!plane) continue
    lines.push(`${plane.label}：${plane.url}`)
    for (const kind of Object.keys(ACCOUNT_KINDS)) {
      const account = plane[kind]
      const username = `${account.username}${account.usernameSource === 'default' ? '（默认）' : ''}`
      const password = accounts
        ? `${accounts[kind][key].password ?? '（未设置）'}${account.passwordSource === 'custom' ? '' : `（${SOURCE_LABELS[account.passwordSource]}）`}`
        : account.hasPassword ? `（已保存，${SOURCE_LABELS[account.passwordSource]}；用 /env ${env.id} --reveal 查看）` : '（未设置）'
      lines.push(`    ${ACCOUNT_KINDS[kind]} 账号：${username}`, `    ${ACCOUNT_KINDS[kind]} 密码：${password}`)
    }
  }
  return [...lines, ...formatEnvTail(env)].join('\n')
}

function formatEnvTail(env) {
  const lines = []
  if (env.note) lines.push(`备注：${env.note}`)
  if (env.tags.length) lines.push(`标签：${env.tags.join(', ')}`)
  if (env.versionHistory.length) {
    lines.push(`版本历史：${env.versionHistory.map((entry) => `${entry.version}${entry.note ? `（${entry.note}）` : ''}`).join(' ← ')}`)
  }
  return lines
}

const SOURCE_LABELS = { custom: '自定义', admin: '同管理面 Web 密码', config: '默认密码', none: '未设置' }

function registerCommand(ctx, store) {
  ctx.effect(() => ctx.commands.register({
    name: 'env',
    description: '查看环境列表与详情：/env 列出全部环境；/env <id> 查看某个环境；/env <id> --reveal 显示生效的账号密码',
    input: { hint: '[<id> [--reveal]]' },
    async handler({ rawInput }) {
      try {
        const tokens = String(rawInput ?? '').trim().split(/\s+/).filter(Boolean)
        const reveal = tokens.includes('--reveal')
        const [id] = tokens.filter((token) => token !== '--reveal')
        if (!id) {
          const [envs, settings] = await Promise.all([store.list(), store.viewSettings()])
          const head = `默认账号：Web ${settings.webUsername}，后端 ${settings.backendUsername}（密码${settings.hasDefaultBackendPassword ? '已单独设置' : '同管理面 Web 密码'}），服务器 ${settings.serverUsername}（密码${settings.hasDefaultServerPassword ? '已单独设置' : '各环境单独设置'}）`
          const text = envs.length === 0
            ? `${head}\n尚未登记任何环境。可用 env_save 新建，或打开「环境管理」面板添加。`
            : `${head}\n共 ${envs.length} 个环境：\n${envs.map(formatEnvLine).join('\n')}`
          return { kind: 'success', text }
        }
        const env = await store.get(id, { reveal })
        return { kind: 'success', text: formatEnvDetail(env, reveal ? accountsOf(env) : null) }
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    },
  }), 'env-manager: command /env')
}

// ---------------------------------------------------------------------------
// HTTP 路由（GUI 面板）
// ---------------------------------------------------------------------------

async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new EnvError('env/body-too-large', '请求体过大。', 413)
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new EnvError('env/invalid-json', '请求体不是合法 JSON。', 400)
  }
}

/** 把 connection.requestRejection 的返回值（undefined | 401 | 403）统一成响应描述。 */
function trustRejection(code) {
  if (code === undefined) return undefined
  return {
    status: code,
    code: code === 401 ? 'env/unauthenticated' : 'env/forbidden',
    error: code === 401 ? '请先登录 DSH。' : '已拒绝不可信或跨站请求。',
  }
}

function readHeader(headers, name) {
  if (!headers) return undefined
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined
  const value = headers[name]
  return Array.isArray(value) ? value[0] : typeof value === 'string' ? value : undefined
}

/** 与 DSH connection 相同的回环判定：localhost、[::1] 或 127.0.0.0/8。 */
function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/** 请求的 Host 是否就是 webServer 的监听地址（忽略端口与 %zone）。 */
function isBindAddress(hostname, bindHost) {
  if (typeof bindHost !== 'string' || bindHost === '') return false
  const zoneAt = bindHost.indexOf('%')
  const address = zoneAt === -1 ? bindHost : bindHost.slice(0, zoneAt)
  try {
    return new URL(`http://${address.includes(':') ? `[${address}]` : address}`).hostname === hostname
  } catch {
    return false
  }
}

/**
 * 旧版本 DSH 没有 `connection.requestRejection` 时的降级围栏（防 DNS 重绑定与跨站请求）：
 * Host 必须是本机回环地址或监听地址；`Sec-Fetch-Site: cross-site` 拒绝；带 Origin 时必须与 Host 同源。
 * 该路径无法校验登录，因此远程访问一律拒绝。通过返回 undefined，否则返回 { status, code, error }。
 */
export function fallbackRequestTrust(request, ctx) {
  const reject = (error) => ({ status: 403, code: 'env/forbidden', error })
  const host = readHeader(request.headers, 'host')
  if (typeof host !== 'string' || host.trim() === '') return reject('请求缺少 Host 头，已拒绝。')
  const protocol = ctx.get('webServer')?.protocol === 'https:' ? 'https:' : 'http:'
  let hostUrl
  try {
    hostUrl = new URL(`${protocol}//${host}`)
  } catch {
    return reject('请求的 Host 无效，已拒绝。')
  }
  if (!isLoopbackHostname(hostUrl.hostname) && !isBindAddress(hostUrl.hostname, ctx.get('webServer')?.host)) {
    return reject('当前 DSH 版本没有连接服务，无法校验登录；环境管理接口只允许本机访问。')
  }
  if (readHeader(request.headers, 'sec-fetch-site') === 'cross-site') return reject('已拒绝跨站请求。')
  const origin = readHeader(request.headers, 'origin')
  if (origin === undefined) return undefined
  let originUrl
  try {
    originUrl = new URL(origin)
  } catch {
    return reject('请求的 Origin 无效，已拒绝。')
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return reject('请求的 Origin 无效，已拒绝。')
  let hostUnderOrigin
  try {
    hostUnderOrigin = new URL(`${originUrl.protocol}//${host}`)
  } catch {
    return reject('请求的 Host 无效，已拒绝。')
  }
  if (originUrl.host !== hostUnderOrigin.host) return reject('已拒绝跨站请求。')
  return undefined
}

function registerRoutes(ctx, store) {
  const handler = async (request, response) => {
    const json = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
    }
    try {
      // 鉴权：优先使用 DSH connection 服务的 Host / Origin / Fetch Metadata 与登录检查；
      // 旧版本没有该服务时退回到自带的同源围栏（只放行本机回环 / 监听地址上的同源请求）。
      const connection = ctx.get('connection')
      const rejection = typeof connection?.requestRejection === 'function'
        ? trustRejection(connection.requestRejection(request))
        : fallbackRequestTrust(request, ctx)
      if (rejection) return json(rejection.status, { ok: false, code: rejection.code, error: rejection.error })

      const url = new URL(request.url ?? '/', 'http://dsh.local')
      let pathname = url.pathname
      if (pathname.startsWith(API_PREFIX)) pathname = pathname.slice(API_PREFIX.length)
      const segments = pathname.split('/').filter(Boolean).map((segment) => decodeURIComponent(segment))
      const method = (request.method ?? 'GET').toUpperCase()

      if (segments[0] === 'settings' && segments.length === 1 && method === 'GET') {
        return json(200, { ok: true, result: { settings: await store.viewSettings() } })
      }
      if (segments[0] === 'settings' && segments.length === 1 && method === 'POST') {
        return json(200, { ok: true, result: { settings: await store.saveSettings(await readJsonBody(request)) } })
      }
      if (segments[0] !== 'envs') throw new EnvError('env/not-found', `未知接口：${method} ${url.pathname}`, 404)
      if (segments.length === 1 && method === 'GET') {
        return json(200, { ok: true, result: { envs: await store.list(), settings: await store.viewSettings() } })
      }
      if (segments.length === 1 && method === 'POST') {
        const { env, created } = await store.save(await readJsonBody(request))
        return json(200, { ok: true, result: { env, created } })
      }
      if (segments.length === 3 && segments[2] === 'secrets' && method === 'GET') {
        return json(200, { ok: true, result: { accounts: await store.secrets(segments[1]) } })
      }
      if (segments.length === 2 && method === 'GET') {
        return json(200, { ok: true, result: { env: await store.get(segments[1]) } })
      }
      if (segments.length === 2 && method === 'POST') {
        const body = await readJsonBody(request)
        const { env, created } = await store.save({ ...body, id: segments[1] })
        return json(200, { ok: true, result: { env, created } })
      }
      if (segments.length === 2 && method === 'DELETE') {
        return json(200, { ok: true, result: { id: await store.remove(segments[1]) } })
      }
      throw new EnvError('env/not-found', `未知接口：${method} ${url.pathname}`, 404)
    } catch (error) {
      const status = error instanceof EnvError ? error.status : 400
      return json(status, { ok: false, code: error?.code ?? 'env/failed', error: error instanceof Error ? error.message : String(error) })
    }
  }
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler }), 'env-manager: routes')
}

// ---------------------------------------------------------------------------

export function apply(ctx) {
  const store = createStore(ctx)
  registerTools(ctx, store)
  ctx.inject(['webServer'], (scoped) => registerRoutes(scoped, store))
  ctx.inject(['commands'], (scoped) => registerCommand(scoped, store))
}

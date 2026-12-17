/* @local/dsh-env-manager — Host half.
 * 环境管理：一个环境 = 基本信息（名称 / 版本 / 标签 / 备注 / 版本历史）+ 若干「环境内容」组件。
 *   内置类型只有一个：主机 server（server 类：主机地址 / 端口 / 服务说明 + 系统账号，用于 DNS 等没有 Web 界面的机器），
 *   可删除（没有环境在用时）、可恢复。管理面 / 业务面 / 租户面 / Web 控制台等 Web 类型都不再内置（≤ 1.4 版本内置），由用户在「类型管理」中自行添加，
 *   或通过插件配置 extraTypes（[{ key, label, category: web | server, required? }]）预置；升级时仍被环境使用的旧内置 Web 类型自动保留为自定义类型。
 *   web 类：地址 + Web 登录账号 + 后端账号，可关联主机；Web 地址可填 IP:端口 或 域名（自动补全为 http://）；
 *   web 内容用 hostKey 关联同一环境下的主机内容，表达「后端在这台机器上（SSH host:22）」。
 *   每个类型可配置必填项（默认：web 类需地址 + Web 密码；主机需主机地址）；每个环境可包含任意多个组件（同一类型也可多个）；新建环境时默认带一个「主机」组件。
 * 账号规则：Web 账号默认 admin、后端账号默认 sopuser、主机系统账号默认 root（均可在「默认账号」中修改）；
 *   密码不继承：Web 密码每个内容各自填写；后端密码留空 = 默认后端密码；主机密码留空 = 默认主机密码。
 *   密码类必填项按「解析后是否存在」判断（有默认密码即视为满足）。
 * 密码保存在 DSH 凭据存储（credentials），列表 / 工具默认不返回明文。
 * 插件不声明 schemastery 配置表单：本地目录链接安装的插件拿不到 DSH 自带的 schemastery 实例，
 *   用外部副本生成的 Config 会让 Loader 在校验时崩溃；extraTypes 直接按原始配置读取（可在 cordis.patch.yml 的 config 中书写）。 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import crypto from 'node:crypto'

export const name = 'env-manager'
export const inject = ['tools', 'storageDomain', 'credentials']
export const API_PREFIX = '/api/env-manager'

const CREDENTIAL_SCOPE = 'envmanager'
const DEFAULTS_KEY = 'defaults'
const SETTINGS_KEY = 'default'

const ID_RE = /^[a-z][a-z0-9-]*$/
const MAX_ID_LENGTH = 64
const MAX_HISTORY = 50
const MAX_COMPONENTS = 64
const MAX_BODY_BYTES = 1024 * 1024

export const BUILTIN_TYPE_KEYS = ['server']
/** 每个类别可配置「必填」的字段（host 对主机始终必填，不提供开关） */
export const TYPE_FIELDS = Object.freeze({
  web: Object.freeze(['url', 'webUsername', 'webPassword', 'backendUsername', 'backendPassword']),
  server: Object.freeze(['port', 'service', 'serverUsername', 'serverPassword']),
})
export const ALL_TYPE_FIELDS = Object.freeze([...TYPE_FIELDS.web, 'host', ...TYPE_FIELDS.server])
export const FIELD_LABELS = Object.freeze({
  url: '地址', webUsername: 'Web 账号', webPassword: 'Web 密码', backendUsername: '后端账号', backendPassword: '后端密码',
  host: '主机地址', port: '端口', service: '服务说明', serverUsername: '系统账号', serverPassword: '密码',
})
/**
 * 各类别的默认必填项（新类型的初始值）：web 类 = 地址 + Web 密码；主机 = 主机地址
 * 账号类开关（webUsername / backendUsername / serverUsername）= 要求显式填写（默认账号不算）；默认不开启，因为默认账号 admin / sopuser / root 总会生效
 */
export const DEFAULT_REQUIRED = Object.freeze({
  web: Object.freeze({ url: true, webPassword: true }),
  server: Object.freeze({ host: true }),
})
/** ≤ 1.3 版本保存过的内置 Web 类型默认值（含 Web 账号）：读取时等价替换为新的默认值 */
const LEGACY_WEB_REQUIRED = Object.freeze({ url: true, webUsername: true, webPassword: true })
export const BUILTIN_TYPES = Object.freeze([
  Object.freeze({ key: 'server', label: '主机', category: 'server', required: DEFAULT_REQUIRED.server }),
])
/**
 * ≤ 1.4 版本的内置 Web 类型；1.5 起不再内置。升级时仍被环境使用的自动保留为自定义类型（planTypeUpgrade），未被使用的直接消失。
 */
export const FORMER_BUILTIN_TYPES = Object.freeze([
  Object.freeze({ key: 'admin', label: '管理面', category: 'web', required: DEFAULT_REQUIRED.web }),
  Object.freeze({ key: 'business', label: '业务面', category: 'web', required: DEFAULT_REQUIRED.web }),
  Object.freeze({ key: 'tenant', label: '租户面', category: 'web', required: DEFAULT_REQUIRED.web }),
  Object.freeze({ key: 'console', label: 'Web 控制台', category: 'web', required: Object.freeze({ url: true }) }),
])
export const CATEGORIES = ['web', 'server']
export const CATEGORY_LABELS = Object.freeze({ web: 'Web 应用 / 系统（地址 + Web 登录 + 后端账号，可关联主机）', server: '主机（IP / 域名 + 系统账号）' })
export const DEFAULT_SETTINGS = Object.freeze({ webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root' })
export const DEFAULT_COMPONENT = Object.freeze({ type: 'server' })

const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])$/

export class EnvError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'EnvError'
    this.code = code
    this.status = status
  }
}

// ---------------------------------------------------------------------------
// 数据结构
// ---------------------------------------------------------------------------
const historyEntrySchema = z.object({ version: z.string(), note: z.string().optional(), at: z.string() }).strict()

/**
 * 环境内容组件：web 类用 url / hostKey / webUsername / backendUsername；server 类（主机）用 host / port / service / serverUsername
 * hostKey：web 内容关联到同一环境下的主机内容（表达「这个 Web 界面的后端在这台机器上」）
 */
const componentSchema = z.object({
  key: z.string().regex(ID_RE),
  type: z.string().min(1),
  name: z.string().optional(),
  url: z.string().optional(),
  hostKey: z.string().optional(),
  webUsername: z.string().optional(),
  backendUsername: z.string().optional(),
  host: z.string().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  service: z.string().optional(),
  serverUsername: z.string().optional(),
}).strict()

export const envSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string(),
  note: z.string().optional(),
  tags: z.array(z.string()).default([]),
  components: z.array(componentSchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
  history: z.array(historyEntrySchema).default([]),
}).strict()

/** 存储层只做最低限度的校验（历史版本的记录形状各不相同），真正的迁移与校验在 migrateEnv 中完成 */
const storedEnvSchema = z.object({ id: z.string().min(1) }).passthrough()

export const settingsSchema = z.object({
  webUsername: z.string().min(1),
  backendUsername: z.string().min(1),
  serverUsername: z.string().min(1).optional(),
  // 界面开关（DSH 设置 → 环境管理）：侧边栏入口、会话顶部按钮、密码是否直接显示明文
  showSidebar: z.boolean().optional(),
  showHeaderButton: z.boolean().optional(),
  revealPasswords: z.boolean().optional(),
}).strict()

/** 环境内容类型（自定义类型可增删；内置类型的名称 / 必填项可改，删除时保留一行 deleted 标记，便于恢复且不会在重启时被重新补入） */
export const typeSchema = z.object({
  key: z.string().regex(ID_RE),
  label: z.string().min(1),
  category: z.enum(['web', 'server']),
  required: z.object(Object.fromEntries(ALL_TYPE_FIELDS.map((field) => [field, z.boolean().optional()]))).optional(),
  deleted: z.boolean().optional(),
}).strict()

export const envDomain = defineDomain({
  name: 'envmanager',
  version: 5,
  compatibleVersions: [1, 2, 3, 4],
  tables: { envs: domainTable(storedEnvSchema), settings: domainTable(settingsSchema), types: domainTable(typeSchema) },
})

// ---------------------------------------------------------------------------
// 类型注册表
// ---------------------------------------------------------------------------
/** 只保留该类别有效的必填开关（主机的主机地址始终必填） */
export function normalizeRequired(category, required) {
  const source = required && typeof required === 'object' ? required : {}
  const fields = TYPE_FIELDS[category] || TYPE_FIELDS.web
  const out = {}
  for (const field of fields) if (source[field] === true) out[field] = true
  if (category === 'server') out.host = true
  return out
}

const sameRequired = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k])
const rowList = (stored) => {
  const source = Array.isArray(stored) ? stored : stored && typeof stored[Symbol.iterator] === 'function' ? Array.from(stored) : []
  return source.filter((row) => row && typeof row === 'object')
}

/**
 * 解析类型列表：内置类型（可用已保存的行覆盖名称 / 必填项；行带 deleted 时不出现）+ 已保存的自定义类型 + 插件配置的扩展类型（仅在尚未存在时补入）。
 * ≤ 1.4 的内置 Web 类型（管理面 / 业务面 / 租户面 / Web 控制台）如今按普通自定义类型读取；其在 ≤ 1.3 保存的旧默认必填项等价替换为新默认值。
 */
export function resolveTypes(extra, stored = []) {
  const rows = rowList(stored)
  const rowOf = (key) => rows.find((row) => row.key === key)
  const types = BUILTIN_TYPES.map((builtin) => {
    const row = rowOf(builtin.key)
    if (row && row.deleted === true) return null
    const label = row && typeof row.label === 'string' && row.label.trim() ? row.label.trim() : builtin.label
    const storedRequired = row?.required && typeof row.required === 'object' ? normalizeRequired(builtin.category, row.required) : null
    const required = !storedRequired ? builtin.required : storedRequired
    return { key: builtin.key, label, category: builtin.category, builtin: true, required: { ...required } }
  }).filter(Boolean)
  const seen = new Set(types.map((t) => t.key))
  const hidden = new Set(BUILTIN_TYPES.filter((b) => rowOf(b.key)?.deleted === true).map((b) => b.key))
  const formerKeys = new Set(FORMER_BUILTIN_TYPES.map((f) => f.key))
  for (const row of rows) {
    const key = String(row.key ?? '').trim()
    if (seen.has(key) || hidden.has(key)) continue
    if (!ID_RE.test(key) || key.length > MAX_ID_LENGTH) throw new EnvError('env/invalid-type', `已保存的类型标识 "${key}" 不合法：需以小写字母开头，仅含小写字母、数字、连字符。`)
    const label = String(row.label ?? '').trim()
    if (!label) throw new EnvError('env/invalid-type', `类型 "${key}" 缺少显示名称。`)
    const category = row.category === 'server' ? 'server' : 'web'
    let required = normalizeRequired(category, row.required)
    if (formerKeys.has(key) && category === 'web' && sameRequired(required, LEGACY_WEB_REQUIRED)) required = { ...DEFAULT_REQUIRED.web }
    types.push({ key, label, category, builtin: false, required: { ...required } })
    seen.add(key)
  }
  const list = Array.isArray(extra) ? extra : []
  list.forEach((raw, index) => {
    const item = raw && typeof raw === 'object' ? raw : {}
    const key = String(item.key ?? '').trim()
    const label = String(item.label ?? '').trim()
    const category = String(item.category ?? 'web').trim() || 'web'
    if (!key && !label) return
    if (!ID_RE.test(key) || key.length > MAX_ID_LENGTH) {
      throw new EnvError('env/invalid-type', `extraTypes[${index}] 的 key "${key}" 不合法：需以小写字母开头，仅含小写字母、数字、连字符。`)
    }
    if (!label) throw new EnvError('env/invalid-type', `extraTypes[${index}]（${key}）缺少显示名称 label。`)
    if (!CATEGORIES.includes(category)) throw new EnvError('env/invalid-type', `extraTypes[${index}]（${key}）的 category "${category}" 无效，只能是 web 或 server。`)
    if (hidden.has(key)) return
    if (BUILTIN_TYPE_KEYS.includes(key)) throw new EnvError('env/invalid-type', `extraTypes[${index}] 的 key "${key}" 与内置类型重复。`)
    if (seen.has(key) || hidden.has(key)) return
    seen.add(key)
    types.push({ key, label, category, builtin: false, required: { ...normalizeRequired(category, item.required) } })
  })
  return types
}

/** 已删除的内置类型（types 表中带 deleted 标记的行），供界面提供「恢复」 */
export function deletedBuiltinTypes(stored = []) {
  const rows = rowList(stored)
  return BUILTIN_TYPES.filter((b) => rows.some((row) => row.key === b.key && row.deleted === true)).map((b) => {
    const row = rows.find((r) => r.key === b.key)
    const label = row && typeof row.label === 'string' && row.label.trim() ? row.label.trim() : b.label
    return { key: b.key, label, category: b.category }
  })
}

/**
 * 类型升级计划（≤ 1.4 → 1.5）：管理面 / 业务面 / 租户面 / Web 控制台 不再内置。
 * 仍被环境使用（usedTypes）的旧内置类型：没有保存行时按原默认值补一行，使其成为自定义类型；已有保存行但必填项仍是 ≤ 1.3 旧默认值（含 Web 账号）的，替换为新默认值。
 * 未被使用的旧内置类型不保留。返回需要写入 types 表的行（没有变化时为空数组）。
 */
export function planTypeUpgrade(stored, usedTypes) {
  const rows = rowList(stored)
  const used = new Set(Array.isArray(usedTypes) ? usedTypes : [])
  const writes = []
  for (const former of FORMER_BUILTIN_TYPES) {
    const row = rows.find((r) => r.key === former.key)
    if (!row) {
      if (used.has(former.key)) writes.push({ key: former.key, label: former.label, category: former.category, required: { ...former.required } })
      continue
    }
    if (row.category === 'server') continue
    const required = normalizeRequired('web', row.required)
    if (sameRequired(required, LEGACY_WEB_REQUIRED)) writes.push({ ...row, required: { ...DEFAULT_REQUIRED.web } })
  }
  return writes
}

const typesView = (types) => types.map((t) => ({ key: t.key, label: t.label, category: t.category, builtin: t.builtin !== false, required: { ...normalizeRequired(t.category, t.required) } }))

// ---------------------------------------------------------------------------
// 纯函数
// ---------------------------------------------------------------------------
export function slugifyId(raw) {
  const source = String(raw ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-')
  const id = source.replace(/[^a-z0-9-]/g, '').replace(/-{2,}/g, '-').replace(/^-|-$/g, '')
  if (!ID_RE.test(id)) throw new EnvError('env/invalid-id', `环境标识 "${raw}" 不合法：需以小写字母开头，仅含小写字母、数字、连字符。`)
  if (id.length > MAX_ID_LENGTH) throw new EnvError('env/invalid-id', `环境标识过长（最多 ${MAX_ID_LENGTH} 个字符）。`)
  return id
}

export function compact(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined))
}

function cleanOptional(value) {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  return text ? text : undefined
}

/** undefined = 保持原值；其他 = 清洗后覆盖（空字符串 / 空白 = 清除） */
function pickOptional(value, fallback) {
  return value === undefined ? fallback : cleanOptional(value)
}

function pickString(value, fallback) {
  return value === undefined ? fallback : String(value ?? '').trim()
}

function isHttpUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Web 地址归一化：完整 http(s):// 地址原样保留；IP:端口 / 域名 / 域名:端口/路径（无协议）自动补全为 http://。
 * 其他协议（ssh://、ftp:// 等）不属于 Web 地址，返回原值交由调用方报错。
 */
export function normalizeWebUrl(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text
  if (/^(\[[0-9A-Fa-f:.]+\]|[^/?#:\s]+)(:\d{1,5})?(\/[^\s]*)?$/i.test(text)) return `http://${text}`
  return text
}

function parseTags(raw) {
  if (Array.isArray(raw)) return raw.map((t) => String(t).trim()).filter(Boolean)
  return String(raw ?? '').split(/[,，\s]+/).map((t) => t.trim()).filter(Boolean)
}

/** 解析主机地址：IP / 域名（可带端口；IPv6 用方括号） */
export function normalizeHost(raw) {
  const text = String(raw ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
  if (!text) throw new EnvError('env/invalid-host', '主机地址不能为空。')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(String(raw).trim()) || /[\s/\\@#?]/.test(text)) {
    throw new EnvError('env/invalid-host', `主机地址 "${raw}" 不合法：只填 IP 或域名（IPv6 用方括号，如 [::1]），不含协议与路径；Web 界面请用业务面 / 管理面 / Web 控制台类型。`)
  }
  let host = text
  let port
  const bracket = /^\[([0-9A-Fa-f:.]+)\](?::(\d{1,5}))?$/.exec(text)
  if (bracket) {
    host = `[${bracket[1]}]`
    port = bracket[2] ? Number(bracket[2]) : undefined
  } else {
    const inline = /^([^:]+):(\d{1,5})$/.exec(text)
    if (inline) {
      host = inline[1]
      port = Number(inline[2])
    }
  }
  if (!HOST_RE.test(host)) {
    throw new EnvError('env/invalid-host', `主机地址 "${raw}" 不合法：只填 IP 或域名（IPv6 用方括号，如 [::1]），不含协议与路径；端口请用 port 字段，Web 界面请用业务面 / 管理面 / Web 控制台类型。`)
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new EnvError('env/invalid-port', `端口 ${port} 不在 1–65535 范围内。`)
  }
  return port === undefined ? { host } : { host, port }
}

function parsePort(value, previous) {
  if (value === undefined) return previous
  const text = cleanOptional(value)
  if (text === undefined) return undefined
  const port = Number(text)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new EnvError('env/invalid-port', `端口 "${text}" 不在 1–65535 范围内。`)
  return port
}

function guessCategory(component) {
  const c = component || {}
  return c.host !== undefined || c.port !== undefined || c.service !== undefined || c.serverUsername !== undefined
    ? 'server'
    : 'web'
}

const isAutoKeyOf = (key, type) => key === type || new RegExp(`^${type}-\\d+$`).test(key)

/**
 * 计算新的组件列表（整体替换语义）。
 * - 带 key 且存在于 prevList：更新该组件（省略的字段保持不变，'' = 清除）；改类型时：同类别保留字段，跨类别只保留名称；
 *   若 key 是旧类型的自动编号（如 server / server-2）则按新类型重新编号，密码随组件迁移。
 * - 不带 key：新增组件，自动编号（type / type-2 …）。
 * 返回 { components, keyMap（新 key → 旧 key）, inputKeys（与输入列表一一对应的结果 key） }。
 */
export function computeComponents(prevList, inputList, types = BUILTIN_TYPES) {
  if (!Array.isArray(inputList)) throw new EnvError('env/invalid-input', 'components 必须是数组。')
  if (inputList.length > MAX_COMPONENTS) throw new EnvError('env/invalid-input', `单个环境最多 ${MAX_COMPONENTS} 个内容。`)
  const known = new Map(types.map((t) => [t.key, t]))
  const categoryOf = (c) => (known.get(c.type) || {}).category || guessCategory(c)
  const prev = Array.isArray(prevList) ? prevList : []
  const referenced = new Set(inputList.map((item) => (item && typeof item === 'object' && item.key !== undefined ? String(item.key).trim() : '')).filter(Boolean))
  const used = new Set()
  const autoKey = (type) => {
    const free = (candidate) => !used.has(candidate) && !referenced.has(candidate)
    if (free(type)) return type
    let n = 2
    while (!free(`${type}-${n}`)) n += 1
    return `${type}-${n}`
  }
  const components = []
  const keyMap = {}
  const inputKeys = []
  for (const item of inputList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new EnvError('env/invalid-input', '每个环境内容必须是对象。')
    const refKey = item.key === undefined ? '' : String(item.key).trim()
    const existing = refKey ? prev.find((c) => c.key === refKey) : undefined
    if (refKey && !existing && item.type === undefined) {
      throw new EnvError('env/component-not-found', `环境内容 "${refKey}" 不存在；新增内容请提供 type（可选：${types.map((t) => t.key).join(' / ')}）。`)
    }
    const type = item.type === undefined ? existing.type : String(item.type ?? '').trim()
    if (!known.has(type)) {
      throw new EnvError('env/unknown-type', `未知的环境内容类型 "${type}"，可用：${types.map((t) => `${t.key}（${t.label}）`).join('、')}。`)
    }
    const def = known.get(type)
    let key = existing ? existing.key : autoKey(type)
    if (existing && type !== existing.type && isAutoKeyOf(existing.key, existing.type)) key = autoKey(type)
    if (used.has(key)) throw new EnvError('env/duplicate-key', `环境内容标识 "${key}" 重复。`)
    used.add(key)
    if (existing) keyMap[key] = existing.key
    inputKeys.push(key)

    const keepFields = existing && categoryOf(existing) === def.category
    const base = existing ? (keepFields ? existing : { name: existing.name }) : {}
    const c = { key, type, name: pickOptional(item.name, base.name) }
    const required = normalizeRequired(def.category, def.required)
    const title = `「${def.label}」${c.name ? `「${c.name}」` : ''}`
    if (def.category === 'server') {
      const hostRaw = item.host === undefined ? base.host : cleanOptional(item.host)
      if (!hostRaw) throw new EnvError('env/missing-field', `${title} 必须填写主机地址（host）。`)
      const normalized = normalizeHost(hostRaw)
      c.host = normalized.host
      c.port = parsePort(item.port, base.port ?? normalized.port)
      c.service = pickOptional(item.service, base.service)
      c.serverUsername = pickOptional(item.serverUsername, base.serverUsername)
      if (required.port && !c.port) throw new EnvError('env/missing-field', `${title} 必须填写端口（port）。`)
      if (required.service && !c.service) throw new EnvError('env/missing-field', `${title} 必须填写服务说明（service）。`)
      if (required.serverUsername && !c.serverUsername) throw new EnvError('env/missing-field', `${title} 必须填写系统账号（serverUsername）；此类型要求显式填写，不能使用默认账号。`)
    } else {
      const url = pickOptional(item.url === undefined ? undefined : normalizeWebUrl(item.url), base.url)
      if (url && !isHttpUrl(url)) throw new EnvError('env/invalid-url', `地址 "${url}" 无法识别：请填写 http(s):// 地址或 IP:端口（自动按 http:// 打开）；SSH 连接请用「主机」类型。`)
      if (required.url && !url) throw new EnvError('env/missing-field', `${title} 必须填写地址（url）。`)
      c.url = url
      const hostKey = pickOptional(item.hostKey, base.hostKey)
      if (hostKey) c.hostKey = hostKey
      c.webUsername = pickOptional(item.webUsername, base.webUsername)
      c.backendUsername = pickOptional(item.backendUsername, base.backendUsername)
      if (required.webUsername && !c.webUsername) throw new EnvError('env/missing-field', `${title} 必须填写 Web 账号（webUsername）；此类型要求显式填写，不能使用默认账号。`)
      if (required.backendUsername && !c.backendUsername) throw new EnvError('env/missing-field', `${title} 必须填写后端账号（backendUsername）；此类型要求显式填写，不能使用默认账号。`)
    }
    components.push(componentSchema.parse(compact(c)))
  }
  resolveHostLinks(components, known, inputList, prevList)
  return { components, keyMap, inputKeys }
}

/**
 * 解析 web 内容的主机关联：支持 "#n"（本次提交的第 n 项，从 1 开始，用于引用同批新增的主机）与内容 key。
 * 显式给出的关联不存在 / 不是主机 → env/invalid-host-link；因删除主机而失效的旧关联静默清除。
 */
function resolveHostLinks(components, known, inputList, prevList = []) {
  for (let index = 0; index < components.length; index += 1) {
    const c = components[index]
    const def = known.get(c.type)
    if (!def || def.category !== 'web' || !c.hostKey) continue
    let target = c.hostKey
    const positional = /^#(\d+)$/.exec(target)
    if (positional) {
      const at = Number(positional[1]) - 1
      target = at >= 0 && at < components.length ? components[at].key : ''
    }
    const host = components.find((item) => item.key === target)
    const hostDef = host ? known.get(host.type) : undefined
    if (host && hostDef && hostDef.category === 'server' && target !== c.key) {
      if (target !== c.hostKey) c.hostKey = target
      continue
    }
    // 只有本次提交显式写了（且与原值不同的）hostKey 才算用户填错；沿用旧值但主机已不存在 / 已不是主机时静默解除关联
    const item = inputList[index]
    const base = prevList.find((p) => p.key === c.key)
    const explicit = item !== undefined && item !== null && typeof item === 'object' && item.hostKey !== undefined && item.hostKey !== base?.hostKey
    if (explicit) {
      throw new EnvError('env/invalid-host-link', `「${def.label}」${c.name ? `「${c.name}」` : ''} 关联的主机内容 "${c.hostKey}" 不存在或不是主机类型；可填同批次提交的序号（如 #2）。`)
    }
    delete c.hostKey
  }
}

/** 校验密码类必填项：按生效结果判断（自设或有默认密码均可；密码不再继承），不通过时抛 env/missing-field */
export function assertRequiredPasswords(env, accounts, types = BUILTIN_TYPES) {
  const known = new Map(types.map((t) => [t.key, t]))
  for (const c of env.components || []) {
    const def = known.get(c.type)
    if (!def) continue
    const required = normalizeRequired(def.category, def.required)
    const acc = accounts[c.key] || {}
    const title = `「${def.label}」${c.name ? `「${c.name}」` : ''}`
    if (def.category === 'server') {
      if (required.serverPassword && !(acc.server && acc.server.hasPassword)) throw new EnvError('env/missing-field', `${title} 必须设置密码（serverPassword，或先设置默认主机密码）。`)
      continue
    }
    if (required.webPassword && !(acc.web && acc.web.hasPassword)) throw new EnvError('env/missing-field', `${title} 必须设置 Web 密码（webPassword）；每个 Web 应用的密码各自填写，不再继承。`)
    if (required.backendPassword && !(acc.backend && acc.backend.hasPassword)) throw new EnvError('env/missing-field', `${title} 必须设置后端密码（backendPassword，或先设置默认后端密码）。`)
  }
}

/**
 * 旧版组件升级（≤ 1.3）：主机上的「Web 控制台地址」拆成独立的「Web 控制台」Web 内容并关联到该主机；≤ 1.5 的「登录方式」字段（access）已移除，读取时丢弃。
 */
export function upgradeComponents(list, types = BUILTIN_TYPES) {
  const known = new Map(types.map((t) => [t.key, t]))
  const out = []
  const used = new Set((Array.isArray(list) ? list : []).map((c) => (c && typeof c === 'object' ? c.key : undefined)).filter(Boolean))
  const autoKey = (type) => {
    let key = type
    for (let n = 2; used.has(key); n += 1) key = `${type}-${n}`
    used.add(key)
    return key
  }
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue
    const c = { ...raw }
    const def = known.get(c.type)
    const consoleUrl = c.consoleUrl
    delete c.consoleUrl
    delete c.access
    out.push(c)
    if (consoleUrl && def && def.category === 'server' && known.get('console')) {
      out.push({ key: autoKey('console'), type: 'console', url: consoleUrl, hostKey: c.key })
    }
  }
  return out
}

/** 旧版记录（v1 ~ v3：业务面 / 管理面 / 租户面字段，或 kind = server）迁移为组件列表 */
export function migrateEnv(raw, types = BUILTIN_TYPES) {
  if (!raw || typeof raw !== 'object') throw new EnvError('env/invalid-record', '环境记录损坏。')
  const now = new Date().toISOString()
  const base = { id: raw.id, name: raw.name, version: raw.version ?? '', note: raw.note, tags: Array.isArray(raw.tags) ? raw.tags : [], createdAt: raw.createdAt ?? now, updatedAt: raw.updatedAt ?? now, history: Array.isArray(raw.history) ? raw.history : [] }
  let components
  if (Array.isArray(raw.components)) {
    components = upgradeComponents(raw.components, types).map((c) => componentSchema.parse(compact(c)))
  } else if (raw.kind === 'server') {
    const s = raw.server || {}
    // v3 记录把 consoleUrl / service / serverUsername 直接存于环境上（server.* 仅为兼容视图形状）
    components = upgradeComponents([compact({ key: 'server', type: 'server', host: s.host ?? raw.host, port: s.port ?? raw.port, consoleUrl: raw.consoleUrl ?? s.consoleUrl, service: raw.service ?? s.service, serverUsername: raw.serverUsername ?? s.serverUsername })], types)
      .map((c) => componentSchema.parse(compact(c)))
  } else if (raw.kind === 'web' || raw.businessUrl !== undefined || raw.adminUrl !== undefined) {
    const legacyUser = (plane, kind) => {
      if (raw[`${plane}${kind}Username`] !== undefined) return raw[`${plane}${kind}Username`]
      if (kind === 'Web') {
        if (plane === 'admin') return raw.adminUsername
        if (plane === 'business' || plane === 'tenant') return raw.loginUsername
      }
      return undefined
    }
    components = []
    for (const plane of ['business', 'admin', 'tenant']) {
      const url = raw[`${plane}Url`]
      if (plane === 'tenant' && !url) continue
      components.push(compact({ key: plane, type: plane, url, webUsername: legacyUser(plane, 'Web'), backendUsername: legacyUser(plane, 'Backend') }))
    }
    components = components.map((c) => componentSchema.parse(c))
  } else {
    throw new EnvError('env/invalid-record', `环境记录 "${raw.id}" 不是可识别的版本。`)
  }
  return envSchema.parse(compact({ ...base, components: components.filter(Boolean) }))
}

/** 计算保存后的环境记录；返回 { env, keyMap, inputKeys }（后两者用于密码迁移） */
export function computeNextEnv(current, input, types = BUILTIN_TYPES, now = new Date().toISOString()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new EnvError('env/invalid-input', '保存内容必须是对象。')
  const id = current ? current.id : slugifyId(input.id)
  const name = pickString(input.name, current?.name)
  if (!name) throw new EnvError('env/missing-field', '环境必须提供名称（name）。')
  const version = input.version === undefined ? (current?.version ?? '') : String(input.version ?? '').trim()
  const changeNote = typeof input.changeNote === 'string' ? input.changeNote.trim() : ''
  let history = current?.history ?? []
  if (current && version !== (current.version ?? '')) history = [{ version: current.version ?? '', note: changeNote || undefined, at: now }, ...history].slice(0, MAX_HISTORY)
  const kept = current?.components ?? []
  const computed = input.components === undefined
    ? { components: kept, keyMap: Object.fromEntries(kept.map((c) => [c.key, c.key])), inputKeys: [] }
    : computeComponents(kept, input.components, types)
  const env = envSchema.parse(compact({
    id, name, version,
    note: pickOptional(input.note, current?.note),
    tags: input.tags === undefined ? (current?.tags ?? []) : parseTags(input.tags),
    components: computed.components,
    createdAt: current?.createdAt ?? now,
    updatedAt: now,
    history,
  }))
  return { env, keyMap: computed.keyMap, inputKeys: computed.inputKeys }
}

// ---------------------------------------------------------------------------
// 密码
// ---------------------------------------------------------------------------
const WEB_PASSWORD_FIELDS = ['webPassword', 'backendPassword']
const SERVER_PASSWORD_FIELDS = ['serverPassword']
const pickPassword = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

/** 把任意版本的凭据 payload 整理为 { components: { [key]: { webPassword?, backendPassword?, serverPassword? } } } */
export function normalizeSecrets(payload) {
  const out = { components: {} }
  if (!payload || typeof payload !== 'object') return out
  const put = (key, fields) => {
    const entry = out.components[key] || {}
    for (const [field, value] of Object.entries(fields)) if (value) entry[field] = value
    if (Object.keys(entry).length) out.components[key] = entry
  }
  // v1：{ loginPassword, adminPassword }
  put('business', { webPassword: pickPassword(payload.loginPassword) })
  put('tenant', { webPassword: pickPassword(payload.loginPassword) })
  put('admin', { webPassword: pickPassword(payload.adminPassword) })
  // v2 / v3：{ web: { plane }, backend: { plane }, server: { password } }
  for (const plane of ['business', 'admin', 'tenant']) {
    put(plane, { webPassword: pickPassword(payload.web && payload.web[plane]), backendPassword: pickPassword(payload.backend && payload.backend[plane]) })
  }
  put('server', { serverPassword: pickPassword(payload.server && payload.server.password) })
  // v4
  if (payload.components && typeof payload.components === 'object') {
    for (const [key, entry] of Object.entries(payload.components)) {
      if (!entry || typeof entry !== 'object') continue
      put(key, { webPassword: pickPassword(entry.webPassword), backendPassword: pickPassword(entry.backendPassword), serverPassword: pickPassword(entry.serverPassword) })
    }
  }
  return out
}

/** 保存后的密码 payload：被保留的组件带走自己的密码，输入中填写的密码写入（'' = 清除），被删除的组件密码随之删除 */
export function computeNextSecrets(current, nextComponents, keyMap, inputKeys, inputComponents) {
  const prev = (current && current.components) || {}
  const next = {}
  for (const c of nextComponents) {
    const carried = keyMap[c.key] ? prev[keyMap[c.key]] : undefined
    const entry = {}
    if (carried) {
      if (pickPassword(carried.webPassword)) entry.webPassword = carried.webPassword
      if (pickPassword(carried.backendPassword)) entry.backendPassword = carried.backendPassword
      if (pickPassword(carried.serverPassword)) entry.serverPassword = carried.serverPassword
    }
    next[c.key] = entry
  }
  const items = Array.isArray(inputComponents) ? inputComponents : []
  items.forEach((item, index) => {
    const key = inputKeys[index]
    const entry = next[key]
    if (!entry || !item || typeof item !== 'object') return
    for (const field of [...WEB_PASSWORD_FIELDS, ...SERVER_PASSWORD_FIELDS]) {
      if (item[field] === undefined) continue
      const value = pickPassword(String(item[field]).trim())
      if (value) entry[field] = value
      else delete entry[field]
    }
  })
  const components = {}
  for (const [key, entry] of Object.entries(next)) if (Object.keys(entry).length) components[key] = entry
  return { components }
}

// ---------------------------------------------------------------------------
// 账号解析 / 视图
// ---------------------------------------------------------------------------
function makeAccount(username, usernameSource, password, passwordSource, reveal) {
  return compact({
    username,
    usernameSource,
    hasPassword: Boolean(password),
    passwordSource,
    password: reveal && password ? password : undefined,
  })
}

/**
 * 解析每个组件的生效账号。密码不继承：Web 密码只取自设值；后端密码留空 = 默认后端密码；主机密码留空 = 默认主机密码。
 * 返回 { [key]: { web, backend } | { server } }，账号字段：username / usernameSource / hasPassword / passwordSource / password?。
 */
export function resolveAccounts(env, secrets, settings = DEFAULT_SETTINGS, defaults = {}, reveal = false, types = BUILTIN_TYPES) {
  const comps = (secrets && secrets.components) || {}
  const known = new Map(types.map((t) => [t.key, t]))
  const components = env.components || []
  const own = (c, field) => pickPassword(comps[c.key] && comps[c.key][field])
  const result = {}
  for (const c of components) {
    const category = (known.get(c.type) || {}).category || guessCategory(c)
    if (category === 'server') {
      const ownPassword = own(c, 'serverPassword')
      const username = cleanOptional(c.serverUsername)
      const configPassword = pickPassword(defaults.serverPassword)
      const password = ownPassword || configPassword
      result[c.key] = {
        server: makeAccount(username || settings.serverUsername, username ? 'custom' : 'default', password, ownPassword ? 'custom' : configPassword ? 'config' : 'none', reveal),
      }
      continue
    }
    const ownWeb = own(c, 'webPassword')
    const webUsername = cleanOptional(c.webUsername)
    const backendUsername = cleanOptional(c.backendUsername)
    const ownBackend = own(c, 'backendPassword')
    const configBackend = pickPassword(defaults.backendPassword)
    const backendPassword = ownBackend || configBackend
    result[c.key] = {
      web: makeAccount(webUsername || settings.webUsername, webUsername ? 'custom' : 'default', ownWeb, ownWeb ? 'custom' : 'none', reveal),
      backend: makeAccount(backendUsername || settings.backendUsername, backendUsername ? 'custom' : 'default', backendPassword, ownBackend ? 'custom' : configBackend ? 'config' : 'none', reveal),
    }
  }
  return result
}

export function serverLoginCommand(component) {
  const c = component || {}
  if (!c.host) return ''
  const host = String(c.host).replace(/^\[|\]$/g, '')
  const port = c.port
  const user = (c.account && c.account.username) || DEFAULT_SETTINGS.serverUsername
  return 'ssh ' + user + '@' + host + (port && port !== 22 ? ' -p ' + port : '')
}

/** 主机摘要（用于 web 内容的「所在主机」）：host[:port] */
function hostSummary(hostView) {
  return hostView.port ? `${hostView.host}:${hostView.port}` : hostView.host
}

/** 对外视图：不含明文密码（reveal = true 时附带）；web 内容附带关联主机摘要 host，主机附带被引用列表 links */
export function viewOf(env, secrets, settings = DEFAULT_SETTINGS, defaults = {}, reveal = false, types = BUILTIN_TYPES) {
  const accounts = resolveAccounts(env, secrets, settings, defaults, reveal, types)
  const known = new Map(types.map((t) => [t.key, t]))
  const views = (env.components || []).map((c) => {
    const def = known.get(c.type)
    const category = (def || {}).category || guessCategory(c)
    const base = { key: c.key, type: c.type, typeLabel: (def || {}).label || c.type, category, name: c.name }
    if (category === 'server') {
      const account = accounts[c.key] ? accounts[c.key].server : {}
      return compact({
        ...base,
        host: c.host,
        port: c.port,
        service: c.service,
        account,
      })
    }
    return compact({ ...base, url: c.url, hostKey: c.hostKey, web: accounts[c.key] ? accounts[c.key].web : {}, backend: accounts[c.key] ? accounts[c.key].backend : {} })
  })
  const hosts = new Map(views.filter((v) => v.category === 'server').map((v) => [v.key, v]))
  for (const v of views) {
    const host = hosts.get(v.hostKey)
    if (v.category === 'server') {
      v.links = views.filter((other) => other.category !== 'server' && other.hostKey === v.key).map((other) => ({ key: other.key, typeLabel: other.typeLabel, name: other.name }))
    } else if (host) {
      v.host = compact({ key: host.key, name: host.name, host: host.host, port: host.port, service: host.service, summary: hostSummary(host), loginCommand: serverLoginCommand(host) })
    }
  }
  const { id, name, version, note, tags, createdAt, updatedAt } = env
  return { id, name, version, note, tags: tags || [], versionHistory: env.history || [], createdAt, updatedAt, components: views }
}

/** 生效账号（含密码），形状与 /secrets 接口一致：{ [key]: { web, backend } | { server } } */
export function accountsOf(view) {
  const out = {}
  for (const c of (view && view.components) || []) {
    out[c.key] = c.category === 'server' ? { server: c.account } : { web: c.web, backend: c.backend }
  }
  return out
}

// ---------------------------------------------------------------------------
// 连通性测试：从运行 DSH 的电脑发起，只测网络可达，不验证账号密码
// ---------------------------------------------------------------------------
const CHECK_TIMEOUT_MS = 5000
const PROBE_ERRORS = {
  ETIMEOUT: '连接超时',
  ENOTFOUND: '域名无法解析',
  EAI_AGAIN: '域名解析失败',
  ECONNREFUSED: '连接被拒绝（端口未开放）',
  EHOSTUNREACH: '主机不可达',
  ENETUNREACH: '网络不可达',
  ECONNRESET: '连接被重置',
  ECONNABORTED: '连接被中断',
  EPIPE: '连接被中断',
  EACCES: '连接被本机拒绝（防火墙或安全软件禁止 DeepSeek Harness 访问该地址或端口）',
  EPERM: '连接被本机拒绝（防火墙或安全软件禁止 DeepSeek Harness 访问该地址或端口）',
  EADDRNOTAVAIL: '地址无效',
  EPROTO: 'TLS 握手失败（对方可能不是 HTTPS 服务，或不支持当前 TLS 版本）',
  ERR_TLS_HANDSHAKE_TIMEOUT: 'TLS 握手超时',
}
/** 把系统 / TLS 的错误码翻译成可读原因；没有登记的错误码按类别归类 */
const probeMessage = (code, fallback) => {
  if (!code) return fallback || '连接失败'
  if (PROBE_ERRORS[code]) return PROBE_ERRORS[code]
  if (code.startsWith('HPE_')) return '对方返回的内容不是 HTTP 响应（该端口可能不是 Web 服务）'
  if (code.startsWith('ERR_TLS_') || code.startsWith('CERT_') || code === 'EPROTO') return PROBE_ERRORS.EPROTO
  if (code.startsWith('ECONN')) return '连接失败'
  return fallback || '连接失败'
}
/** 证书校验未通过的具体原因（探测时不校验证书，这里只用于提示） */
export function describeCertError(code) {
  if (!code) return '证书不受信任'
  if (code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN') return '证书为自签名'
  if (code === 'CERT_HAS_EXPIRED' || code === 'CERT_NOT_YET_VALID') return code === 'CERT_HAS_EXPIRED' ? '证书已过期' : '证书尚未生效'
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return '证书与地址域名不匹配'
  if (code.startsWith('UNABLE_TO_')) return '证书链不受信任'
  return '证书不受信任'
}

/** 连接主机端口（默认 SSH 22）：{ state: ok | fail, ms, code?, message? } */
export function probeHost(host, port = 22, timeoutMs = CHECK_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const started = Date.now()
    let done = false
    let socket
    const finish = (result) => {
      if (done) return
      done = true
      if (socket) socket.destroy()
      resolve({ ...result, ms: Date.now() - started })
    }
    try {
      socket = net.connect({ host, port })
    } catch (error) {
      return finish({ state: 'fail', code: error?.code ?? 'ECONN', message: probeMessage(error?.code, error?.message) })
    }
    socket.setTimeout(timeoutMs, () => finish({ state: 'fail', code: 'ETIMEOUT', message: PROBE_ERRORS.ETIMEOUT }))
    socket.once('connect', () => finish({ state: 'ok' }))
    socket.once('error', (error) => finish({ state: 'fail', code: error?.code ?? 'ECONN', message: probeMessage(error?.code, error?.message) }))
  })
}

/** 对 HTTPS 地址做一次不校验证书、兼容旧版 TLS 的握手，只判断服务是否在线 */
const probeTlsHandshake = (target, timeoutMs = CHECK_TIMEOUT_MS) =>
  new Promise((resolve) => {
    const started = Date.now()
    const isIp = net.isIP(target.hostname) > 0
    let socket
    const finish = (result) => {
      if (socket) socket.destroy()
      resolve({ ...result, ms: Date.now() - started })
    }
    try {
      socket = tls.connect({
        host: target.hostname,
        port: target.port || 443,
        servername: isIp ? undefined : target.hostname,
        rejectUnauthorized: false,
        minVersion: 'TLSv1',
        ciphers: 'DEFAULT:@SECLEVEL=0',
        secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
      })
    } catch (error) {
      return finish({ ok: false, code: error?.code ?? 'ETLS', message: probeMessage(error?.code, error?.message) })
    }
    socket.setTimeout(timeoutMs, () => finish({ ok: false, code: 'ETIMEOUT', message: PROBE_ERRORS.ETIMEOUT }))
    socket.once('secureConnect', () => {
      const cert = socket.authorizationError
      finish({ ok: true, tlsError: cert ? describeCertError(cert) : undefined })
    })
    socket.once('error', (error) => finish({ ok: false, code: error?.code ?? 'ETLS', message: probeMessage(error?.code, error?.message) }))
  })

/**
 * 请求 Web 地址：有响应即视为可达（5xx 记为服务报错，证书不受信任记为提醒）。
 * HTTPS 握手失败时进一步区分：地址写成了 https:// 但对方是 HTTP 服务；或对方只支持旧版 TLS。
 */
export async function probeUrl(url, timeoutMs = CHECK_TIMEOUT_MS) {
  const started = Date.now()
  let target
  try {
    target = new URL(url)
  } catch {
    return { state: 'fail', code: 'EINVALID', message: '地址无效', ms: 0 }
  }
  const secure = target.protocol === 'https:'
  const ms = () => Date.now() - started
  const first = await new Promise((resolve) => {
    let done = false
    const finish = (result) => {
      if (done) return
      done = true
      resolve(result)
    }
    const request = (secure ? https : http).get(
      target,
      { rejectUnauthorized: false, timeout: timeoutMs, headers: { 'User-Agent': 'dsh-env-manager' } },
      (response) => {
        const status = response.statusCode || 0
        const cert = secure ? response.socket && response.socket.authorizationError : undefined
        response.destroy()
        const tlsError = cert ? describeCertError(cert) : undefined
        finish(compact({ state: status >= 500 ? 'error' : tlsError ? 'warn' : 'ok', status, tlsError }))
      },
    )
    request.on('timeout', () => {
      request.destroy()
      finish({ state: 'fail', code: 'ETIMEOUT', message: PROBE_ERRORS.ETIMEOUT })
    })
    request.on('error', (error) => finish({ state: 'fail', code: error?.code ?? 'ECONN', message: probeMessage(error?.code, error?.message) }))
  })

  if (first.state !== 'fail' || !secure) return { ...first, ms: ms() }
  if (first.code === 'ETIMEOUT' || first.code === 'ENOTFOUND' || first.code === 'EAI_AGAIN' || first.code === 'ECONNREFUSED') return { ...first, ms: ms() }

  // https:// 握手失败：先看同一端口是否其实是 HTTP 服务
  const plain = target.port ? `http://${target.hostname}:${target.port}${target.pathname}${target.search}` : `http://${target.hostname}${target.pathname}${target.search}`
  const asHttp = await probeUrl(plain, timeoutMs)
  if (asHttp.state === 'ok' || asHttp.state === 'error') {
    return { state: 'warn', status: asHttp.status, message: '该地址提供的是 HTTP 服务，应使用 http:// 而不是 https://', ms: ms() }
  }
  // 再用兼容旧版 TLS 的方式握手：能连上说明服务在线，只是无法按常规 HTTPS 访问
  const handshake = await probeTlsHandshake(target, timeoutMs)
  if (handshake.ok) {
    return { state: 'warn', tlsError: handshake.tlsError, message: 'TLS 可以连接，但常规 HTTPS 请求失败（对方可能只支持较旧的 TLS 版本或加密套件）', ms: ms() }
  }
  return { state: 'fail', code: first.code, message: first.code === 'EPROTO' || String(first.code).startsWith('ERR_TLS_') ? `${PROBE_ERRORS.EPROTO}` : first.message, ms: ms() }
}

/** 测试一个环境的全部环境内容；结果只保存在调用方，不写入存储 */
export async function checkEnv(view) {
  const items = (view && view.components) || []
  const results = await Promise.all(
    items.map(async (c) => {
      if (c.category === 'server') {
        if (!c.host) return { key: c.key, category: 'server', state: 'skip', message: '未配置主机地址' }
        return { key: c.key, category: 'server', target: `${c.host}${c.port ? `:${c.port}` : ''}`, ...(await probeHost(c.host, c.port || 22)) }
      }
      if (!c.url) return { key: c.key, category: 'web', state: 'skip', message: '未配置地址' }
      return { key: c.key, category: 'web', target: c.url, ...(await probeUrl(c.url)) }
    }),
  )
  const count = (state) => results.filter((r) => r.state === state).length
  return { id: view.id, checkedAt: new Date().toISOString(), results, summary: compact({ ok: count('ok'), warn: count('warn'), error: count('error'), fail: count('fail'), skip: count('skip') }) }
}

const CHECK_STATE_TEXT = { ok: '可达', warn: '可达，有提醒', error: '服务报错', fail: '不可达', skip: '未测试' }

/** 连通性结果的可读文本（Agent 工具与 /env 命令共用） */
export function formatCheck(check, view) {
  const known = new Map(((view && view.components) || []).map((c) => [c.key, c]))
  const title = (key) => {
    const c = known.get(key)
    return c ? `${c.typeLabel}${c.name ? `「${c.name}」` : ''}` : key
  }
  const lines = check.results.map((r) => {
    let detail
    if (r.state === 'ok') detail = r.category === 'server' ? `SSH 端口可连 · ${r.ms} ms` : `HTTP ${r.status} · ${r.ms} ms`
    else if (r.state === 'warn') detail = r.status ? `HTTP ${r.status} · ${r.ms} ms（${r.message || r.tlsError}）` : `${r.message}${r.tlsError ? `（${r.tlsError}）` : ''}`
    else if (r.state === 'error') detail = `HTTP ${r.status} · ${r.ms} ms（服务返回错误）`
    else detail = r.message
    return `  ${title(r.key)}  ${r.target || '—'}   ${detail}`
  })
  const s = check.summary || {}
  const tested = (s.ok || 0) + (s.warn || 0) + (s.error || 0) + (s.fail || 0)
  const overall = !tested
    ? '没有可测试的内容'
    : s.fail
      ? s.ok || s.warn || s.error ? '部分不可达' : '全部不可达'
      : s.error
        ? '可达，有服务报错'
        : s.warn ? '可达，证书有提醒' : '全部可达'
  return [`${view ? `${view.name}（${view.id}）` : check.id}  ${overall}  ${new Date(check.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })}`, ...lines].join('\n')
}

export { CHECK_STATE_TEXT }

// ---------------------------------------------------------------------------
// 存储
// ---------------------------------------------------------------------------
export function createStore(ctx, types = [...BUILTIN_TYPES], extra = []) {
  let domainPromise
  let disposed = false
  let currentTypes = types
  let currentRows = []
  const seed = Array.isArray(extra) ? extra : []
  ctx.effect(() => () => { disposed = true }, 'env-manager: store')

  const secretsKey = (id) => credentialKey(CREDENTIAL_SCOPE, id)
  const defaultsKey = () => credentialKey(CREDENTIAL_SCOPE, DEFAULTS_KEY)

  /** 用已保存的类型行刷新类型列表（内置项可被覆盖名称 / 必填项；带 deleted 的内置项不出现） */
  const refreshTypes = (rows) => {
    currentRows = Array.isArray(rows) ? rows : []
    try {
      currentTypes = resolveTypes(seed, currentRows)
    } catch (error) {
      console.error('[env-manager] 已保存的类型数据无效，暂用默认类型：%s', error?.message || error)
      currentTypes = resolveTypes(seed)
    }
    return currentTypes
  }

  /** 对外的类型状态：当前类型列表 + 已删除（可恢复）的内置类型 */
  const typeState = () => ({ types: typesView(currentTypes), deleted: deletedBuiltinTypes(currentRows) })

  async function domain() {
    if (!domainPromise) {
      domainPromise = (async () => {
        const opened = await ctx.storageDomain.open(envDomain)
        if (disposed) {
          await opened.close()
          throw new EnvError('env/disposed', '环境管理插件已卸载。', 503)
        }
        ctx.effect(() => () => opened.close(), 'env-manager: close domain')
        const t = opened.table('types')
        const rows = Array.from(t.keys(), (key) => t.get(key))
        refreshTypes(rows)
        // ≤ 1.4 → 1.5：管理面 / 业务面 / 租户面 / Web 控制台 不再内置，仍被使用的自动保留为自定义类型
        const writes = planTypeUpgrade(rows, await collectUsedTypes(opened, rows))
        for (const row of writes) await t.put(row.key, row)
        if (writes.length) {
          refreshTypes(Array.from(t.keys(), (key) => t.get(key)))
          console.info('[env-manager] 类型升级：%s', writes.map((row) => `「${row.label}」保留为自定义类型`).join('、'))
        }
        return opened
      })().catch((error) => {
        domainPromise = undefined
        throw error
      })
    }
    return domainPromise
  }

  /** 环境记录（含旧版记录迁移后）实际使用到的类型 key；用于判断旧内置 Web 类型是否仍被使用 */
  async function collectUsedTypes(d, rows) {
    const envTable = d.table('envs')
    const formerRows = FORMER_BUILTIN_TYPES.filter((f) => !rows.some((row) => row && row.key === f.key)).map((f) => ({ key: f.key, label: f.label, category: f.category }))
    let all
    try {
      all = resolveTypes(seed, [...rows, ...formerRows])
    } catch {
      all = resolveTypes(seed, formerRows)
    }
    const used = new Set()
    for (const raw of Array.from(envTable.keys(), (key) => envTable.get(key))) {
      try {
        for (const c of migrateEnv(raw, all).components) used.add(c.type)
      } catch {
        // 无法解析的记录在 list() 中同样会被跳过
      }
    }
    return Array.from(used)
  }

  async function table(name) {
    const d = await domain()
    return d.table(name)
  }

  /** 新增或修改类型：内置类型可改名称与必填项（对已删除的内置类型调用 = 恢复并自定义）；自定义类型创建后类别不可改 */
  async function saveType(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new EnvError('env/invalid-input', '类型必须是对象。')
    await domain()
    const key = String(input.key ?? '').trim()
    const existing = currentTypes.find((t) => t.key === key) || BUILTIN_TYPES.find((t) => t.key === key)
    if (!ID_RE.test(key) || key.length > MAX_ID_LENGTH) throw new EnvError('env/invalid-type', `类型标识 "${key}" 不合法：需以小写字母开头，仅含小写字母、数字、连字符。`)
    const label = pickString(input.label, existing?.label)
    if (!label) throw new EnvError('env/invalid-type', `类型 "${key}" 缺少显示名称。`)
    let category = existing?.category
    if (input.category !== undefined && String(input.category).trim() !== '') {
      const requested = String(input.category).trim()
      if (!CATEGORIES.includes(requested)) throw new EnvError('env/invalid-type', `类型 "${key}" 的类别 "${requested}" 无效，只能是 web 或 server。`)
      if (existing && requested !== existing.category) throw new EnvError('env/invalid-type', `类型 "${key}" 的类别创建后不能修改（当前 ${existing.category}）。`)
      category = requested
    }
    if (!category) category = 'web'
    // 必填项：HTTP 传 required 对象；工具传 requireXxx 平铺布尔；未提及的保持原值
    const flags = input.required && typeof input.required === 'object' && !Array.isArray(input.required)
      ? input.required
      : Object.fromEntries(Object.entries(input).filter(([name, value]) => /^require[A-Z]/.test(name) && typeof value === 'boolean').map(([name, value]) => [name[7].toLowerCase() + name.slice(8), value]))
    const required = normalizeRequired(category, { ...(existing?.required || DEFAULT_REQUIRED[category]), ...flags })
    const t = await table('types')
    await t.put(key, typeSchema.parse({ key, label, category, required }))
    refreshTypes(Array.from(t.keys(), (k) => t.get(k)))
    return typeState()
  }

  /** 仍在使用某类型的环境 id（按迁移后的组件列表判断，旧版记录也算） */
  async function typeUsers(key) {
    const t = await table('envs')
    const users = []
    for (const raw of Array.from(t.keys(), (k) => t.get(k))) {
      if (!raw || typeof raw !== 'object') continue
      let used = Array.isArray(raw.components) && raw.components.some((c) => c && c.type === key)
      if (!used) {
        try {
          used = migrateEnv(raw, currentTypes).components.some((c) => c.type === key)
        } catch {
          used = false
        }
      }
      if (used) users.push(raw.id)
    }
    return users
  }

  /** 删除类型：仍有环境在用时拒绝；自定义类型删除保存行，内置类型改为保留 deleted 标记（可恢复，且重启时不会重新补入） */
  async function deleteType(rawKey) {
    await domain()
    const key = String(rawKey ?? '').trim()
    const def = currentTypes.find((t) => t.key === key)
    if (!def) throw new EnvError('env/unknown-type', `类型 "${key}" 不存在。`, 404)
    const users = await typeUsers(key)
    if (users.length) throw new EnvError('env/type-in-use', `类型「${def.label}」正被 ${users.length} 个环境使用（${users.join('、')}），请先修改或删除这些环境中的对应内容。`, 409)
    const tt = await table('types')
    if (def.builtin) {
      await tt.put(key, typeSchema.parse({ key, label: def.label, category: def.category, required: normalizeRequired(def.category, def.required), deleted: true }))
    } else {
      await tt.delete(key)
    }
    refreshTypes(Array.from(tt.keys(), (k) => tt.get(k)))
    return typeState()
  }

  /** 恢复已删除的内置类型（恢复为默认名称与必填项） */
  async function restoreType(rawKey) {
    await domain()
    const key = String(rawKey ?? '').trim()
    const builtin = BUILTIN_TYPES.find((t) => t.key === key)
    if (!builtin) throw new EnvError('env/invalid-type', `类型 "${key}" 不是内置类型，无需恢复；自定义类型请重新添加。`)
    const tt = await table('types')
    if (!currentTypes.some((t) => t.key === key)) await tt.delete(key)
    refreshTypes(Array.from(tt.keys(), (k) => tt.get(k)))
    return typeState()
  }

  async function readSecrets(id) {
    const record = await ctx.credentials.readRecord(secretsKey(id))
    return normalizeSecrets(record && record.kind === 'grant' ? record.payload : undefined)
  }

  /** 整体写入密码 payload；没有任何密码时删除凭据记录 */
  async function writeSecrets(id, payload) {
    const hasValue = Object.values(payload.components || {}).some((entry) => entry && Object.keys(entry).length)
    if (!hasValue) {
      await ctx.credentials.deleteRecord(secretsKey(id))
      return
    }
    await ctx.credentials.modifyRecord(secretsKey(id), async () => ({ kind: 'grant', payload }))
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
      showSidebar: stored?.showSidebar !== false,
      showHeaderButton: stored?.showHeaderButton !== false,
      revealPasswords: stored?.revealPasswords === true,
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

  /** 工具输出中的默认账号：不含界面开关（开关只用于图形界面） */
  async function accountSettings() {
    const { showSidebar, showHeaderButton, revealPasswords, ...accounts } = await viewSettings()
    return accounts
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
    const pickFlag = (key, label) => {
      if (input[key] === undefined) return current[key]
      if (typeof input[key] !== 'boolean') throw new EnvError('env/invalid-input', `「${label}」必须是开关值（true / false）。`)
      return input[key]
    }
    const next = {
      webUsername: pick('webUsername'), backendUsername: pick('backendUsername'), serverUsername: pick('serverUsername'),
      showSidebar: pickFlag('showSidebar', '显示侧边栏入口'),
      showHeaderButton: pickFlag('showHeaderButton', '显示会话顶部按钮'),
      revealPasswords: pickFlag('revealPasswords', '密码直接显示明文'),
    }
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

  const loadEnv = (raw) => migrateEnv(raw, currentTypes)

  async function resolveId(raw) {
    const t = await table('envs')
    const key = String(raw ?? '').trim()
    if (key && t.get(key) !== undefined) return key
    let slug = key
    try { slug = slugifyId(key) } catch { /* keep raw */ }
    if (t.get(slug) !== undefined) return slug
    throw new EnvError('env/not-found', `未找到环境 ${JSON.stringify(raw)}。可先用 env_list 查看全部环境。`, 404)
  }

  async function currentEnv(rawId) {
    const t = await table('envs')
    const id = await resolveId(rawId)
    return loadEnv(t.get(id))
  }

  async function context() {
    const [settings, defaults] = await Promise.all([getSettings(), readDefaults()])
    return { settings, defaults, types: currentTypes }
  }

  async function list({ reveal = false } = {}) {
    const [t, ctxInfo] = await Promise.all([table('envs'), context()])
    const envs = []
    for (const [, raw] of t.entries()) {
      let env
      try { env = loadEnv(raw) } catch (error) { console.warn('[env-manager] 跳过无法解析的环境记录 %s: %s', raw && raw.id, error?.message || error); continue }
      envs.push(env)
    }
    envs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id))
    const result = []
    for (const env of envs) result.push(viewOf(env, await readSecrets(env.id), ctxInfo.settings, ctxInfo.defaults, reveal, currentTypes))
    return result
  }

  async function get(rawId, { reveal = false } = {}) {
    const [env, ctxInfo] = await Promise.all([currentEnv(rawId), context()])
    return viewOf(env, await readSecrets(env.id), ctxInfo.settings, ctxInfo.defaults, reveal, currentTypes)
  }

  /** 生效账号（含明文密码与来源），供 --reveal / GET secrets。 */
  async function secrets(rawId) {
    return accountsOf(await get(rawId, { reveal: true }))
  }

  async function persist(current, input) {
    const t = await table('envs')
    const { env, keyMap, inputKeys } = computeNextEnv(current, input, currentTypes)
    const id = env.id
    const prevSecrets = current ? await readSecrets(id) : { components: {} }
    const nextSecrets = computeNextSecrets(prevSecrets, env.components, keyMap, inputKeys, input.components)
    const ctxInfo = await context()
    if (input.components !== undefined) assertRequiredPasswords(env, resolveAccounts(env, nextSecrets, ctxInfo.settings, ctxInfo.defaults, false, currentTypes), currentTypes)
    // 先写密码再写记录：中断时最多留下一条无记录的凭据（无害），不会出现「记录存在但密码缺失」
    await writeSecrets(id, nextSecrets)
    await t.put(id, env)
    return { env: viewOf(env, await readSecrets(id), ctxInfo.settings, ctxInfo.defaults, false, currentTypes), created: current === undefined, ...ctxInfo }
  }

  /** 新建或整体更新环境；input.id 与 current.id 必须一致 */
  async function save(input) {
    if (!input || typeof input !== 'object') throw new EnvError('env/invalid-input', '保存内容必须是对象。')
    const t = await table('envs')
    const id = slugifyId(input.id)
    const current = t.get(id) === undefined ? undefined : loadEnv(t.get(id))
    const result = await persist(current, { ...input, id })
    if (result.env.id !== id) throw new EnvError('env/invalid-id', `不允许通过保存修改环境 ID。`)
    return result
  }

  /** 新增（不带 key）或更新（带 key）一个环境内容 */
  async function setComponent(rawId, input) {
    if (!input || typeof input !== 'object') throw new EnvError('env/invalid-input', '环境内容必须是对象。')
    const current = await currentEnv(rawId)
    const key = input.key === undefined ? '' : String(input.key).trim()
    const existing = key ? current.components.find((c) => c.key === key) : undefined
    if (key && !existing) throw new EnvError('env/component-not-found', `环境 "${current.id}" 中没有标识为 "${key}" 的环境内容；新增内容请去掉 key 并提供 type。`, 404)
    const items = existing
      ? current.components.map((c) => (c.key === key ? { ...c, ...compactInput(input) } : c))
      : [...current.components, compactInput(input)]
    return persist(current, { components: items })
  }

  /** 删除一个环境内容（连同它的密码） */
  async function removeComponent(rawId, key) {
    const current = await currentEnv(rawId)
    const target = String(key ?? '').trim()
    if (!current.components.some((c) => c.key === target)) throw new EnvError('env/component-not-found', `环境 "${current.id}" 中没有标识为 "${target}" 的环境内容。`, 404)
    return persist(current, { components: current.components.filter((c) => c.key !== target) })
  }

  async function remove(rawId) {
    const t = await table('envs')
    const id = await resolveId(rawId)
    await t.delete(id)
    await ctx.credentials.deleteRecord(secretsKey(id))
    return id
  }

  return {
    ready: () => domain(),
    types: () => typesView(currentTypes),
    typeState,
    list, get, secrets, save, setComponent, removeComponent, remove,
    getSettings, viewSettings, accountSettings, saveSettings,
    saveType, deleteType, restoreType,
    check: async (rawId) => checkEnv(await get(rawId)),
    checkAll: async () => Promise.all((await list()).map((env) => checkEnv(env))),
  }
}

/** 只保留有意义的输入字段（去掉 undefined），避免覆盖组件的原值 */
function compactInput(input) {
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined))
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
const SOURCE_LABELS = { custom: '自定义', config: '默认密码', none: '未设置' }

const ID_PARAM = str('环境标识（小写字母、数字、连字符），可用 env_list 查看')
const COMPONENT_PARAM = str('环境内容标识（组件 key），例如 admin / business / server；省略时按 type 匹配第一个')

function findComponent(view, selector) {
  const list = view.components || []
  if (!selector) return list
  const key = String(selector).trim()
  const byKey = list.find((c) => c.key === key)
  if (byKey) return [byKey]
  const byType = list.filter((c) => c.type === key)
  if (byType.length) return byType
  throw new EnvError('env/component-not-found', `环境 "${view.id}" 中没有 "${key}" 对应的环境内容（可用：${list.map((c) => c.key + '（' + c.typeLabel + '）').join('、') || '无'}）。`, 404)
}

function componentLine(c) {
  const label = c.typeLabel + (c.name ? `「${c.name}」` : '')
  if (c.category === 'server') {
    const host = c.host + (c.port ? ':' + c.port : '')
    const parts = [`主机 ${host}`, c.service ? `服务 ${c.service}` : '', `系统账号 ${accountSummary(c.account || {})}`]
    return `${label}：${parts.filter(Boolean).join('  ')}`
  }
  return `${label}：${c.url || '未配置地址'}${c.host ? `  所在主机 ${c.host.summary}` : ''}  Web ${accountSummary(c.web || {})}  后端 ${accountSummary(c.backend || {})}`
}

function formatOpen(view, components) {
  const lines = [`环境 ${view.id}（${view.name}） 版本 ${view.version || '—'}`]
  for (const c of components) {
    if (c.category === 'server') {
      const host = c.host + (c.port ? ':' + c.port : '')
      const cmd = serverLoginCommand(c)
      lines.push(`- ${c.typeLabel}${c.name ? `（${c.name}）` : ''}：主机 ${host}${c.service ? `（${c.service}）` : ''}  系统账号 ${accountSummary(c.account || {})}`)
      if (cmd) lines.push(`  登录命令：\`${cmd}\``)
      continue
    }
    const url = c.url ? `[${c.url}](${c.url})` : '未配置地址'
    lines.push(`- ${c.typeLabel}${c.name ? `（${c.name}）` : ''}：${url}  Web ${accountSummary(c.web || {})}｜后端 ${accountSummary(c.backend || {})}`)
    if (c.host && c.host.loginCommand) lines.push(`  所在主机：${c.host.summary}${c.host.service ? `（${c.host.service}）` : ''}  登录命令：\`${c.host.loginCommand}\``)
  }
  lines.push('在「环境管理」面板中可一键打开地址、显示 / 复制密码（env_get revealSecrets=true 也可获取）。')
  return lines.join('\n')
}

function registerTools(ctx, store) {
  const register = (tool) => ctx.effect(() => ctx.tools.register(defineTool(tool)), `env-manager: tool ${tool.name}`)
  const withEnv = async (args, fn) => fn(await store.get(args.id))

  register({
    name: 'env_list',
    description: '列出全部环境：基本信息，以及每个环境包含的内容（管理面 / 业务面 / 租户面 / 主机等，含地址、主机、账号与是否有密码）。不返回明文密码。',
    parameters: {},
    output: textOutput,
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', title: '查看环境列表', kind: 'read' }),
    async execute() {
      const [envs, settings] = await Promise.all([store.list(), store.accountSettings()])
      return toJson({ envs, settings, types: store.types() })
    },
  })

  register({
    name: 'env_get',
    description: '查看单个环境详情（含每个内容的生效账号与密码来源）。默认不返回明文密码；revealSecrets=true 时附带。',
    parameters: { id: { ...ID_PARAM, required: true }, revealSecrets: { type: 'boolean', description: '是否返回明文密码（会进入对话记录，仅在用户明确需要时使用）' } },
    output: textOutput,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({ card: 'generic', title: `查看环境 ${args.id}`, kind: 'read' }),
    async execute(args) {
      const view = await store.get(args.id, { reveal: args.revealSecrets === true })
      return toJson({ env: view, settings: await store.accountSettings(), types: store.types() })
    },
  })

  register({
    name: 'env_save',
    description: '新建或更新环境的基本信息（名称 / 版本 / 标签 / 备注）。省略的字段保持不变。新建环境时需提供 id 与 name；环境内容（管理面 / 业务面 / 主机等）用 env_component_set 添加。',
    parameters: {
      id: { ...ID_PARAM, required: true },
      name: str('环境名称，例如 开发环境'),
      version: str('当前版本号，例如 v1.2.0；修改后旧版本自动记入版本历史'),
      changeNote: str('版本变更说明（仅在版本号变化时记录）'),
      tags: str('标签，逗号分隔，例如 生产, 华东；「名:值」形式（如 环境:开发）的标签可在界面中逐级筛选，书写顺序即筛选条件的顺序'),
      note: str('备注（空字符串 = 清除）'),
    },
    output: textOutput,
    presentCall: (args) => ({ card: 'generic', title: `${args.name ? '保存' : '更新'}环境 ${args.id}`, kind: 'other' }),
    async execute(args) {
      const result = await store.save(args)
      return toJson({ created: result.created, saved: result.env, types: store.types() })
    },
  })

  register({
    name: 'env_component_set',
    description: '新增或更新环境中的一个内容。类型 type 见 env_types：admin 管理面 / business 业务面 / tenant 租户面 / console Web 控制台（填 url、hostKey、webUsername、webPassword、backendUsername、backendPassword），server 主机（填 host、port、service、serverUsername、serverPassword），以及自定义类型。不带 key = 新增（自动编号）；带 key = 更新，省略字段保持不变，空字符串 = 清除。url 可填 IP:端口（自动补全 http://）。hostKey 把 web 内容关联到同环境的主机内容（表达后端所在机器），新增时可用 #序号 引用同批提交的项。必填项由类型配置决定（内置：管理面 / 业务面 / 租户面需地址与 Web 密码，Web 控制台需地址，主机需主机地址）。改类型时跨类别会清空原字段，密码随之迁移。',
    parameters: {
      id: { ...ID_PARAM, required: true },
      key: str('要更新的内容标识；新增时省略'),
      type: str('内容类型 key，可用类型见 env_types'),
      name: str('内容别名（可选），例如 华东业务面'),
      url: str('web 类：访问地址（http(s):// 或 IP:端口 / 域名，后者自动补全为 http://）'),
      hostKey: str('web 类：关联的同环境主机内容 key（空 = 取消关联）'),
      webUsername: str('web 类：Web 登录账号（空 = 默认账号）'),
      webPassword: str('web 类：Web 登录密码（空字符串 = 清除自设密码）'),
      backendUsername: str('web 类：后端账号（空 = 默认账号）'),
      backendPassword: str('web 类：后端密码（空 = 清除自设密码，恢复默认）'),
      host: str('server 类：主机地址（IP / 域名，可带端口）'),
      port: { type: 'integer', description: 'server 类：端口（1–65535；空 = 清除）' },
      service: str('server 类：服务说明，例如 DNS / DHCP'),
      serverUsername: str('server 类：系统账号（空 = 默认账号）'),
      serverPassword: str('server 类：密码（空 = 清除自设密码，恢复默认）'),
    },
    output: textOutput,
    presentCall: (args) => ({ card: 'generic', title: `${args.key ? '更新' : '新增'}环境内容 ${args.key || args.type || ''}`, kind: 'other', rawInput: maskSecrets(args) }),
    async execute(args) {
      const result = await store.setComponent(args.id, args)
      return toJson({ env: result.env, types: store.types() })
    },
  })

  register({
    name: 'env_component_remove',
    description: '删除环境中的一个内容（连同它的账号密码）。',
    parameters: { id: { ...ID_PARAM, required: true }, key: { ...COMPONENT_PARAM, required: true } },
    output: textOutput,
    presentCall: (args) => ({ card: 'generic', title: `删除环境内容 ${args.id}/${args.key}`, kind: 'other' }),
    async execute(args) {
      const result = await store.removeComponent(args.id, args.key)
      return toJson({ env: result.env })
    },
  })

  register({
    name: 'env_types',
    description: '查看环境内容类型（内置仅「主机」；管理面 / 业务面 / 租户面等 Web 类型由用户在类型管理中自行添加）及每种类型的类别与必填项。',
    parameters: {},
    output: textOutput,
    isConcurrencySafe: () => true,
    presentCall: () => ({ card: 'generic', title: '查看环境内容类型', kind: 'read' }),
    async execute() {
      return toJson(store.typeState())
    },
  })

  register({
    name: 'env_type_set',
    description: '新增或修改环境内容类型。category=web（地址 + Web 登录 + 后端账号，如 管理面 / 业务面 / 租户面 / 运维面）或 server（主机 + 系统账号）。必填项用 requireXxx 布尔设置，未提及的保持不变；主机的主机地址始终必填。对已删除的内置类型调用 = 恢复并自定义。',
    parameters: {
      key: { type: 'string', required: true, description: '类型标识（小写字母开头，小写字母 / 数字 / 连字符），例如 admin' },
      label: str('显示名称，例如 管理面'),
      category: str('类别（新建后不可修改）', { enum: [...CATEGORIES] }),
      requireUrl: { type: 'boolean', description: 'web 类：地址必填' },
      requireWebUsername: { type: 'boolean', description: 'web 类：Web 账号必填（必须显式填写，默认账号不算）' },
      requireWebPassword: { type: 'boolean', description: 'web 类：Web 密码必填（每个 Web 应用各自设置，不继承）' },
      requireBackendUsername: { type: 'boolean', description: 'web 类：后端账号必填（必须显式填写，默认账号不算）' },
      requireBackendPassword: { type: 'boolean', description: 'web 类：后端密码必填（可用默认后端密码）' },
      requirePort: { type: 'boolean', description: 'server 类：端口必填' },
      requireService: { type: 'boolean', description: 'server 类：服务说明必填' },
      requireServerUsername: { type: 'boolean', description: 'server 类：系统账号必填（必须显式填写，默认账号不算）' },
      requireServerPassword: { type: 'boolean', description: 'server 类：密码必填（可用默认主机密码）' },
    },
    output: textOutput,
    presentCall: (args) => ({ card: 'generic', title: `${args.label && args.category ? '新增' : '修改'}环境内容类型 ${args.key}`, kind: 'other' }),
    async execute(args) {
      return toJson(await store.saveType(args))
    },
  })

  register({
    name: 'env_type_delete',
    description: '删除环境内容类型（内置的「主机」也可删除，删除后可用 env_type_restore 恢复）。仍有环境使用该类型时拒绝（env/type-in-use）。',
    parameters: { key: { type: 'string', required: true, description: '要删除的类型标识' } },
    output: textOutput,
    presentCall: (args) => ({ card: 'generic', title: `删除环境内容类型 ${args.key}`, kind: 'other' }),
    async execute(args) {
      return toJson(await store.deleteType(args.key))
    },
  })

  register({
    name: 'env_type_restore',
    description: '恢复已删除的内置类型（恢复为默认名称与必填项）。',
    parameters: { key: { type: 'string', required: true, description: '要恢复的内置类型标识，例如 server' } },
    output: textOutput,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({ card: 'generic', title: `恢复环境内容类型 ${args.key}`, kind: 'other' }),
    async execute(args) {
      return toJson(await store.restoreType(args.key))
    },
  })

  register({
    name: 'env_check',
    description: '测试环境连通性（从运行 DSH 的电脑发起，只测网络可达，不验证账号密码）：Web 地址发 HTTP 请求看状态码和耗时，主机测 SSH 端口能否连上。省略 id = 测试全部环境。',
    // 可选参数：DSH 的工具 schema 要求 required 只能为 true，可选参数应省略该字段
    parameters: { id: { type: 'string', description: '环境标识；省略时测试全部环境。' } },
    output: textOutput,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({ card: 'generic', title: `测试环境连通性 ${args.id || '（全部）'}`, kind: 'other' }),
    async execute(args) {
      const views = args.id ? [await store.get(args.id)] : await store.list()
      const checks = await Promise.all(views.map((env) => checkEnv(env)))
      return checks.map((check) => formatCheck(check, views.find((env) => env.id === check.id))).join('\n\n')
    },
  })

  register({
    name: 'env_settings',
    description: '查看或修改默认账号：Web 账号（初始 admin）、后端账号（初始 sopuser）、主机系统账号（初始 root）、默认后端密码、默认主机密码。不带参数 = 查看；账号传空字符串恢复内置默认；密码传空字符串 = 清除。',
    parameters: {
      webUsername: str('默认 Web 登录账号'),
      backendUsername: str('默认后端账号'),
      serverUsername: str('默认主机系统账号'),
      backendPassword: str('默认后端密码（空字符串 = 清除，清除后后端密码显示为未设置）'),
      serverPassword: str('默认主机密码（空字符串 = 清除）'),
    },
    output: textOutput,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({ card: 'generic', title: '默认账号', kind: 'other', rawInput: maskSecrets(args) }),
    async execute(args) {
      const hasChange = ['webUsername', 'backendUsername', 'serverUsername', 'backendPassword', 'serverPassword'].some((key) => args[key] !== undefined)
      if (hasChange) await store.saveSettings(args)
      return toJson({ settings: await store.accountSettings() })
    },
  })

  register({
    name: 'env_delete',
    description: '删除环境及其全部账号密码（不可恢复）。',
    parameters: { id: { ...ID_PARAM, required: true } },
    output: textOutput,
    presentCall: (args) => ({ card: 'generic', title: `删除环境 ${args.id}`, kind: 'other' }),
    async execute(args) {
      await store.remove(args.id)
      return toJson({ deleted: args.id })
    },
  })

  register({
    name: 'env_open',
    description: '返回环境（或其中某个内容）的地址 / 主机与账号摘要，用于跳转：web 类给出可点击链接，主机给出 SSH 登录命令。',
    parameters: { id: { ...ID_PARAM, required: true }, component: COMPONENT_PARAM },
    output: textOutput,
    isConcurrencySafe: () => true,
    presentCall: (args) => ({ card: 'generic', title: `打开环境 ${args.id}`, kind: 'read' }),
    async execute(args) {
      return withEnv(args, async (view) => formatOpen(view, findComponent(view, args.component)))
    },
  })
}

// ---------------------------------------------------------------------------
// 斜杠命令 /env
// ---------------------------------------------------------------------------
function formatEnvLine(env) {
  const head = `- ${env.id}  ${env.name}${env.version ? `  [${env.version}]` : ''}`
  if (!env.components.length) return head + '\n    （尚无内容）'
  return head + '\n    ' + env.components.map((c) => (c.category === 'server' ? `${c.typeLabel} ${c.host}${c.port ? ':' + c.port : ''}` : `${c.typeLabel} ${c.url || '未配置'}`)).join(' ｜ ')
}

function formatComponentDetail(c, accounts) {
  const lines = [`  [${c.key}] ${c.typeLabel}${c.name ? `「${c.name}」` : ''}`]
  if (c.category === 'server') {
    const acc = accounts[c.key] ? accounts[c.key].server : {}
    lines.push(`     主机：${c.host}${c.port ? ':' + c.port : ''}${c.service ? `  服务：${c.service}` : ''}`)
    lines.push(`     系统账号：${acc.username || '—'}${acc.usernameSource === 'default' ? '（默认）' : ''}  密码：${acc.hasPassword ? (acc.password || '••••••••') + `（${SOURCE_LABELS[acc.passwordSource] || acc.passwordSource}）` : '未设置'}`)
    const cmd = serverLoginCommand(c)
    if (cmd) lines.push(`     登录命令：${cmd}`)
    if (c.links && c.links.length) lines.push(`     关联内容：${c.links.map((link) => `${link.typeLabel}${link.name ? `「${link.name}」` : ''}`).join('、')}`)
    return lines.join('\n')
  }
  lines.push(`     地址：${c.url || '未配置'}`)
  if (c.host) lines.push(`     所在主机：${c.host.summary}${c.host.service ? `（${c.host.service}）` : ''}${c.host.loginCommand ? `  登录命令：${c.host.loginCommand}` : ''}`)
  for (const kind of ['web', 'backend']) {
    const acc = accounts[c.key] ? accounts[c.key][kind] : {}
    lines.push(`     ${kind === 'web' ? 'Web 账号' : '后端账号'}：${acc.username || '—'}${acc.usernameSource === 'default' ? '（默认）' : ''}  密码：${acc.hasPassword ? (acc.password || '••••••••') + `（${SOURCE_LABELS[acc.passwordSource] || acc.passwordSource}）` : '未设置'}`)
  }
  return lines.join('\n')
}

function formatEnvDetail(env, accounts) {
  const lines = [`${env.id}  ${env.name}  版本 ${env.version || '—'}`, ...env.components.map((c) => formatComponentDetail(c, accounts))]
  if (env.note) lines.push(`  备注：${env.note}`)
  if (env.tags.length) lines.push(`  标签：${env.tags.join(', ')}`)
  if (env.versionHistory.length) lines.push(`  版本历史：${env.versionHistory.map((h) => `${h.version}${h.note ? `（${h.note}）` : ''}`).join(' → ')}`)
  lines.push('  更新时间：' + (env.updatedAt || '—'))
  return lines.join('\n')
}

function registerCommand(ctx, store) {
  ctx.effect(() => ctx.commands.register({
    name: 'env',
    description: '查看环境：/env 列出全部；/env <id> 查看详情；/env <id> --reveal 显示明文密码',
    input: { hint: '[<id> [--reveal]]' },
    handler: async ({ rawInput }) => {
      const text = String(rawInput ?? '').trim()
      const reveal = /(^|\s)--reveal(\s|$)/.test(text)
      const id = text.replace(/--reveal/g, '').trim()
      try {
        if (!id) {
          const [envs, settings] = await Promise.all([store.list(), store.viewSettings()])
          if (!envs.length) return { kind: 'success', text: '还没有环境。可在「环境管理」面板新建，或告诉助手：新建一个开发环境。' }
          const defaults = `默认账号：Web ${settings.webUsername}，后端 ${settings.backendUsername}，主机 ${settings.serverUsername}（后端密码${settings.hasDefaultBackendPassword ? '默认使用「默认后端密码」' : '各内容单独设置'}；主机密码${settings.hasDefaultServerPassword ? '默认使用「默认主机密码」' : '各环境单独设置'}）`
          return { kind: 'success', text: `环境列表（${envs.length}）\n${defaults}\n${envs.map(formatEnvLine).join('\n')}` }
        }
        const view = await store.get(id, { reveal })
        return { kind: 'success', text: formatEnvDetail(view, accountsOf(view)) }
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
      }
    },
  }), 'env-manager: command')
}

// ---------------------------------------------------------------------------
// HTTP 接口（面板使用）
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
      await store.ready()
      const types = store.types()
      const ok = (result) => json(200, { ok: true, result })

      if (segments[0] === 'types' && segments.length === 1 && method === 'GET') return ok(store.typeState())
      if (segments[0] === 'types' && segments.length === 2 && method === 'POST') {
        const body = await readJsonBody(request)
        return ok(await store.saveType({ ...(body && typeof body === 'object' && !Array.isArray(body) ? body : {}), key: segments[1] }))
      }
      if (segments[0] === 'types' && segments.length === 2 && method === 'DELETE') return ok(await store.deleteType(segments[1]))
      if (segments[0] === 'types' && segments.length === 3 && segments[2] === 'restore' && method === 'POST') return ok(await store.restoreType(segments[1]))
      if (segments[0] === 'settings' && segments.length === 1 && method === 'GET') return ok({ settings: await store.viewSettings() })
      if (segments[0] === 'settings' && segments.length === 1 && method === 'POST') return ok({ settings: await store.saveSettings(await readJsonBody(request)) })
      if (segments[0] === 'check' && segments.length === 1 && method === 'POST') return ok({ checks: await store.checkAll() })
      if (segments[0] !== 'envs') throw new EnvError('env/not-found', `未知接口：${method} ${url.pathname}`, 404)
      if (segments.length === 1 && method === 'GET') {
        const [envs, settings] = await Promise.all([store.list(), store.viewSettings()])
        return ok({ envs, settings, types })
      }
      if (segments.length === 1 && method === 'POST') {
        const body = await readJsonBody(request)
        const { env, created, settings } = await store.save(body)
        return ok({ env, created, settings, types })
      }
      if (segments.length === 3 && segments[2] === 'secrets' && method === 'GET') return ok({ accounts: await store.secrets(segments[1]) })
      if (segments.length === 3 && segments[2] === 'check' && method === 'POST') return ok(await store.check(segments[1]))
      if (segments.length === 2 && method === 'GET') {
        const [env, settings] = await Promise.all([store.get(segments[1]), store.viewSettings()])
        return ok({ env, settings, types })
      }
      if (segments.length === 2 && method === 'POST') {
        const body = await readJsonBody(request)
        const { env, created, settings } = await store.save({ ...body, id: segments[1] })
        return ok({ env, created, settings, types })
      }
      if (segments.length === 2 && method === 'DELETE') return ok({ id: await store.remove(segments[1]) })
      throw new EnvError('env/not-found', `未知接口：${method} ${url.pathname}`, 404)
    } catch (error) {
      const status = error instanceof EnvError ? error.status : 400
      return json(status, { ok: false, code: error?.code ?? 'env/failed', error: error instanceof Error ? error.message : String(error) })
    }
  }
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler }), 'env-manager: routes')
}

// ---------------------------------------------------------------------------

export function apply(ctx, config) {
  let types
  let extra = config?.extraTypes
  try {
    types = resolveTypes(extra)
  } catch (error) {
    console.error('[env-manager] 插件配置 extraTypes 无效：%s', error?.message || error)
    types = resolveTypes([])
    extra = []
  }
  const store = createStore(ctx, types, extra)
  registerTools(ctx, store)
  ctx.inject(['webServer'], (scoped) => registerRoutes(scoped, store))
  ctx.inject(['commands'], (scoped) => registerCommand(scoped, store))
}

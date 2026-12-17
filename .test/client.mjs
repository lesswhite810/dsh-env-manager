// Client smoke test (v4 component model): load client.js under a fake window/document, apply() with a mock ctx,
// server-render the components, and verify every DSH theme token used in CSS really exists
// in the installed design-platform.css (light + dark) or carries a fallback.
// Host 响应统一包装为 { ok: true, result }，这里的 fetch mock 与之一致。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const depsRequire = createRequire(pathToFileURL(path.resolve('.test/deps/index.cjs')))
const React = depsRequire('react')
const { renderToString } = depsRequire('react-dom/server')
const h = React.createElement

const registered = []
const opened = []
const selectedPanels = []
let tabDef
const windowOpenCalls = []
let loadArg
const styleNodes = []

globalThis.window = {
  __ModuleLoader__: { load(arg) { loadArg = arg } },
  open(url, target, features) { windowOpenCalls.push({ url, target, features }) },
}
Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US', clipboard: { writeText: async () => {} } }, configurable: true, writable: true })
globalThis.document = {
  visibilityState: 'visible',
  createElement(tag) { const el = { tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, remove() { this.removed = true } }; styleNodes.push(el); return el },
  querySelector(selector) {
    const m = /^style\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(selector)
    if (!m) return null
    return styleNodes.find((el) => !el.removed && el.tag === 'style' && el.attrs[m[1]] !== undefined && (m[2] === undefined || el.attrs[m[1]] === m[2])) || null
  },
  head: { appendChild() {} },
  body: { appendChild() {}, removeChild() {} },
  addEventListener() {}, removeEventListener() {},
}

// ---- fixtures: Host viewOf() / accountsOf() shapes (v4)
const TYPES = [
  { key: 'server', label: '主机', category: 'server', builtin: true, required: { host: true } },
  { key: 'admin', label: '管理面', category: 'web', builtin: false, required: { url: true, webPassword: true } },
  { key: 'business', label: '业务面', category: 'web', builtin: false, required: { url: true, webPassword: true } },
  { key: 'tenant', label: '租户面', category: 'web', builtin: false, required: { url: true, webPassword: true } },
  { key: 'console', label: 'Web 控制台', category: 'web', builtin: false, required: { url: true } },
]
const SETTINGS = { webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root', hasDefaultBackendPassword: true, hasDefaultServerPassword: false }
const AT = '2026-12-01T08:00:00.000Z'
const web = (key, type, typeLabel, url, w, b, extra) => ({ key, type, typeLabel, category: 'web', url, web: w, backend: b, ...extra })
const HOST_OBJ = { key: 'server', name: undefined, host: '1.1.1.1', port: 22, service: '应用服务器', summary: '1.1.1.1:22', loginCommand: 'ssh root@1.1.1.1' }
const ENV = {
  id: 'dev', name: '开发环境', version: 'v1.1.0', note: 'n', tags: ['dev'], createdAt: AT, updatedAt: AT,
  versionHistory: [{ version: 'v1.0.0', note: '升级', at: AT }],
  components: [
    web('admin', 'admin', '管理面', 'https://admin.dev.example.com/',
      { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
      { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'config' }),
    web('business', 'business', '业务面', 'http://1.1.1.1:31943/',
      { username: 'devuser', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom' },
      { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'config' },
      { hostKey: 'server', host: HOST_OBJ }),
    web('tenant', 'tenant', '租户面', 'https://tenant.dev.example.com/',
      { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
      { username: 'sopuser', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }),
    { key: 'server', type: 'server', typeLabel: '主机', category: 'server', host: '1.1.1.1', port: 22, service: '应用服务器',
      account: { username: 'root', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
      links: [{ key: 'business', typeLabel: '业务面', name: undefined }] },
  ],
}
const SERVER = {
  id: 'dns', name: 'DNS 服务器', version: 'v1.0.0', tags: ['基础设施'], createdAt: AT, updatedAt: AT, versionHistory: [],
  components: [
    { key: 'server', type: 'server', typeLabel: '主机', category: 'server', host: '192.168.1.53', service: 'DNS / DHCP',
      account: { username: 'root', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' }, links: [{ key: 'console', typeLabel: 'Web 控制台', name: undefined }] },
    web('console', 'console', 'Web 控制台', 'http://192.168.1.53:8443/', undefined, undefined, { hostKey: 'server', host: { ...HOST_OBJ, host: '192.168.1.53', port: undefined, service: 'DNS / DHCP', summary: '192.168.1.53', loginCommand: 'ssh root@192.168.1.53' } }),
  ],
}
const RDP = { ...SERVER, id: 'jump', name: '跳板机', version: '', components: [{ key: 'server', type: 'server', typeLabel: '主机', category: 'server', host: '10.0.0.1', port: 3390,
  account: { username: 'administrator', usernameSource: 'custom', hasPassword: false, passwordSource: 'none' } }] }
const MIXED = {
  id: 'prod', name: '生产环境', version: 'v2', tags: [], createdAt: AT, updatedAt: AT, versionHistory: [],
  components: [
    web('admin', 'admin', '管理面', undefined, { username: 'admin', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }, { username: 'sopuser', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }),
    { key: 'server', type: 'server', typeLabel: '主机', category: 'server', host: '10.0.0.9', account: { username: 'root', usernameSource: 'default', hasPassword: false, passwordSource: 'none' } },
  ],
}
const ACCOUNTS = {
  admin: { web: { username: 'admin', password: 'adminpw', source: 'custom' }, backend: { username: 'sopuser', password: 'be-default', source: 'config' } },
  business: { web: { username: 'devuser', password: 'bizpw', source: 'custom' }, backend: { username: 'sopuser', password: 'be-default', source: 'config' } },
  tenant: { web: { username: 'admin', password: 'tenantpw', source: 'custom' }, backend: { username: 'sopuser', password: null, source: 'none' } },
  server: { server: { username: 'root', password: 'rootpw', source: 'custom' } },
}
const SERVER_ACCOUNTS = { server: { server: { username: 'root', password: 'rootpw', source: 'custom' } }, console: { web: { username: 'admin', password: null, source: 'none' }, backend: { username: 'sopuser', password: null, source: 'none' } } }
/** 连通性结果（与 Host checkEnv 的输出形状一致） */
const CHECK_FIXTURE = (id) => ({ id, checkedAt: '2026-12-03T07:51:49.000Z', results: [
  { key: 'admin', category: 'web', target: 'http://admin.example.com/', state: 'ok', status: 200, ms: 12 },
  { key: 'business', category: 'web', target: 'http://1.1.1.1:31943/', state: 'fail', code: 'ETIMEOUT', message: '连接超时' },
  { key: 'server', category: 'server', target: '1.1.1.1', state: 'ok', ms: 3 },
], summary: { ok: 2, fail: 1 } })
const fetchCalls = []
globalThis.fetch = async (url, init = {}) => {
  fetchCalls.push({ url, init })
  const ok = (result) => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) })
  const method = init.method || 'GET'
  if (url === '/api/env-manager/check' && method === 'POST') return ok({ checks: [CHECK_FIXTURE('dev'), CHECK_FIXTURE('dns')] })
  const checkMatch = url.match(/\/envs\/([^/]+)\/check$/)
  if (checkMatch && method === 'POST') return ok(CHECK_FIXTURE(checkMatch[1]))
  if (url.endsWith('/envs') && method === 'GET') return ok({ envs: [ENV, SERVER, RDP, MIXED], settings: SETTINGS, types: TYPES })
  if (url.endsWith('/secrets')) return ok({ accounts: url.includes('/dns/') ? SERVER_ACCOUNTS : ACCOUNTS })
  if (url.endsWith('/settings')) return ok({ settings: { ...SETTINGS, ...(method === 'POST' ? JSON.parse(init.body) : {}) } })
  if (url.endsWith('/envs') && method === 'POST') { const body = JSON.parse(init.body); return ok({ env: { ...ENV, ...body }, created: body.id !== 'dev', settings: SETTINGS, types: TYPES }) }
  if (url.endsWith('/types')) return ok({ types: TYPES, deleted: [] })
  if (/\/restore$/.test(url)) return ok({ types: TYPES, deleted: [] })
  if (/\/types\/[^/]+$/.test(url)) {
    const key = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1))
    const body = method === 'POST' ? JSON.parse(init.body) : null
    const next = TYPES.filter((t) => t.key !== key).concat(method === 'POST' ? [{ key, category: 'web', builtin: false, ...body }] : [])
    return ok({ types: next, deleted: method === 'DELETE' && key === 'server' ? [{ key: 'server', label: '主机', category: 'server' }] : [] })
  }
  if (method === 'DELETE') return ok({ id: 'dev' })
  return { ok: false, status: 404, json: async () => ({ ok: false, error: 'not found' }) }
}

await import('../client.js')
assert.ok(loadArg, 'ModuleLoader.load called')
assert.equal(loadArg.id, '@local/dsh-env-manager')
const mod = loadArg.factory((name) => depsRequire(name))
assert.deepEqual(mod.inject, ['slots', 'layout'])
const { EnvPage, EnvDetail, EnvCard, EnvForm, EnvPanel, EnvView, PanelIcon, ComponentRow, ComponentDetail, HostChip, SettingsDialog, TypesDialog, SettingsSection, SectionIcon, CopyButton, SecretValue, setUi, getUi, UI_KEYS, UI_LABELS, matchPath, stepActive, dimensionOrder, drillRows, drillPick, FilterBar, buildInput, formFromEnv, componentItem, newItem, newForm, serverLoginCommand, normalizeWebUrl, webUrlOf, requiredOf, jump, jumpInAppFromPage, backToConversation, openMainPage, openPanel, api, fetchEnvs, getAccounts, saveSettings, getTypes, saveType, deleteType, restoreType, formatTime, matches, CSS, DEFAULT_SETTINGS, DEFAULT_REQUIRED, TYPE_FIELDS, FIELD_LABELS, BUILTIN_TYPES } = mod.__internals
assert.deepEqual(BUILTIN_TYPES.map((t) => t.key), ['server'], 'only 主机 is built-in')
assert.equal(DEFAULT_SETTINGS.serverUsername, 'root')
assert.equal(normalizeWebUrl('1.1.1.1:31943'), 'http://1.1.1.1:31943'); assert.equal(normalizeWebUrl('app.example.com/path'), 'http://app.example.com/path'); assert.equal(normalizeWebUrl('[::1]:8443'), 'http://[::1]:8443')
assert.equal(normalizeWebUrl('https://x.example.com'), 'https://x.example.com'); assert.equal(normalizeWebUrl('mailto:a@b.c'), 'mailto:a@b.c')

// ---- theme: every --dsw-* token referenced must exist in the real DSH theme CSS (or have a fallback)
const themeCssPath = path.resolve('.test/deps/design-platform.css')
const themeCss = fs.existsSync(themeCssPath) ? fs.readFileSync(themeCssPath, 'utf8') : ''
const defined = new Set([...themeCss.matchAll(/(--dsw-[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
const used = [...CSS.matchAll(/var\((--dsw-[a-z0-9-]+)(\s*,)?/g)].map((m) => ({ name: m[1], fallback: !!m[2] }))
const missing = used.filter((u) => !defined.has(u.name) && !u.fallback)
assert.deepEqual(missing, [], 'tokens without definition and without fallback')
assert.doesNotMatch(CSS, /--dsw-alias-brand-text\b/, 'brand-text equals the button fill (black on black in light theme)')
assert.match(CSS, /--dem-on-primary:var\(--dsw-alias-label-primary-foreground/)
if (themeCss) {
  for (const t of ['bg-base', 'bg-layer-1', 'card-fill', 'border-l2', 'label-primary', 'label-secondary', 'label-tertiary', 'link', 'button-primary-fill', 'button-primary-hover', 'label-primary-foreground', 'interactive-bg-hover', 'state-error-primary', 'state-business-tertiary', 'state-warn-tertiary', 'markdown-tag', 'specific-input-major', 'scrollbar-bg-l1']) {
    assert.ok(defined.has('--dsw-alias-' + t) || defined.has('--dsw-' + t), 'token ' + t)
  }
}
assert.ok(!/rgba\(/.test(CSS.replace(/var\([^)]*\)/g, '').replace(/rgba\(0,0,0,[^)]*\)/g, '')), 'no hard-coded colors outside var() fallbacks (black-alpha scrim/shadow allowed)')
for (const cls of ['.dem-comp-row{', '.dem-comp-editor{', '.dem-add{', '.dem-dialog-backdrop{', '.dem-page{']) assert.ok(CSS.includes(cls), 'css has ' + cls)

// ---- apply(): registrations
const ctx = {
  effect(fn, label) { const d = fn(); return typeof d === 'function' ? d : () => {} },
  inject(deps, cb) { assert.deepEqual(deps, ['sidebarRight', 'sidebarRightTabs']); cb(ctx); return () => {} },
  sidebarRightTabs: { register(def) { tabDef = def; return () => {} } },
  sidebarRight: { openTab(kind, opts) { opened.push({ kind, opts }) }, openTabIn(sessionId, kind, opts) { opened.push({ sessionId, kind, opts }) } },
  // DSH 约定：activePanelId 为 null 表示当前会话（会话不是独立的面板 id）
  layout: { selectPanel(id) { selectedPanels.push(id) }, panelInfo: { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} } },
  slots: {
    inject(slot, cb) { const d = cb(); return typeof d === 'function' ? d : () => {} },
    register(opts, component) { const entry = { ...opts, component }; registered.push(entry); return () => { entry.removed = true } },
  },
  get(name) { return name === 'locale' ? { getLocale: () => 'en-US' } : undefined },
}
const live = (name) => registered.filter((r) => r.name === name && !r.removed)
mod.apply(ctx)
assert.equal(tabDef.kind, 'env-manager')
assert.equal(tabDef.priority, 'extension')
assert.equal(tabDef.title(), '环境管理')
assert.equal(tabDef.guide.length, 1)
const style = document.querySelector('style[data-dsh-env-manager="style"]')
assert.ok(style, 'stylesheet injected')
assert.match(style.textContent, /\.dem-page\{/)
const main = registered.find((r) => r.name === 'main')
assert.equal(main.key, 'env-manager')
assert.equal(main.component, EnvPage)
// 导航入口按「显示侧边栏入口」开关动态注册：读取到设置前不注册，读取后按设置显示
assert.equal(live('sidebar.panellist').length, 0, '导航入口在读取到设置前不注册')
assert.equal(live('conversation.view').length, 0, '会话页签在读取到设置前不注册')
await new Promise((resolve) => setTimeout(resolve, 30))
assert.deepEqual(fetchCalls.map((c) => c.url), ['/api/env-manager/settings'], 'apply() 读取界面开关')
assert.equal(live('sidebar.panellist').length, 1, '默认显示侧边栏入口')
const nav = live('sidebar.panellist')[0]
assert.equal(nav.id, 'env-manager')
assert.equal(nav.label(), '环境管理')
assert.equal(typeof nav.order, 'number')
assert.equal(nav.component, PanelIcon)
// DSH 设置窗口 → 环境管理（设置页 + 导航图标，id 与设置页一致）
const section = live('settings.section')[0]
assert.equal(section.id, 'env-manager')
assert.equal(section.label(), '环境管理')
assert.equal(section.component, SettingsSection)
assert.equal(live('settings.section.icon').length, 1)
assert.equal(live('settings.section.icon')[0].id, 'env-manager')
assert.equal(live('settings.section.icon')[0].component, SectionIcon)
setUi({ ...getUi(), showSidebar: false })
assert.equal(live('sidebar.panellist').length, 0, '关闭「显示侧边栏入口」后导航入口被注销')
setUi({ ...getUi(), showSidebar: true })
assert.equal(live('sidebar.panellist').length, 1, '重新打开后再次注册')
const pane = registered.find((r) => r.name === 'sidebar.right.pane.tab')
assert.equal(pane.key, '@local/dsh-env-manager')
// 会话顶部入口是页签而不是按钮：注册为 DSH 的会话视图页签（conversation.view），与「对话」并列
assert.equal(registered.filter((r) => r.name === 'conversation.session.header.actions').length, 0, '不再注册会话顶部按钮')
const viewTab = live('conversation.view')[0]
assert.equal(viewTab.id, 'env-manager')
assert.equal(viewTab.label(), '环境')
assert.equal(viewTab.component, EnvView)
assert.deepEqual(viewTab.inject('session-1'), { ctx })

// ---- icons / 会话页签
const iconHtml = renderToString(h(PanelIcon, { size: 18 }))
assert.match(iconHtml, /<svg[^>]*width="18"/)
assert.match(iconHtml, /<rect/)
assert.doesNotMatch(iconHtml, /#[0-9a-f]{3,6}/i, 'panel icon is monochrome (currentColor)')
assert.match(CSS, /\.dem-view\{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;isolation:isolate\}/, '页签内容区铺满会话视图区域')
const viewHtml = renderToString(h(EnvView, { ctx }))
assert.match(viewHtml, /^<div class="dem-view"><div class="dem-page">/)
assert.match(viewHtml, /环境管理/)
assert.doesNotMatch(viewHtml, /返回会话/, '页签内不需要「返回会话」按钮：切换页签即可回到对话')
// 关闭「显示会话顶部页签」后注销页签，重新打开后再次注册
setUi({ ...getUi(), showHeaderButton: false })
assert.equal(live('conversation.view').length, 0, '关闭「显示会话顶部页签」后页签被注销')
setUi({ ...getUi(), showHeaderButton: true })
assert.equal(live('conversation.view').length, 1, '重新打开后再次注册')
assert.equal(registered.filter((r) => r.name === 'conversation.view').length, 2, '每次开关都重新注册一个新的条目')

// ---- DSH 设置窗口 → 环境管理：三个开关
assert.match(renderToString(h(SectionIcon)), /<svg[^>]*width="16"/)
let sectionHtml = renderToString(h(SettingsSection))
for (const label of Object.values(UI_LABELS)) assert.ok(sectionHtml.includes(label), '设置项：' + label)
assert.deepEqual(UI_KEYS.map((key) => UI_LABELS[key]), ['显示侧边栏入口', '显示会话顶部页签', '密码直接显示明文'])
assert.equal((sectionHtml.match(/class="dem-setting-row"/g) || []).length, 3)
assert.equal((sectionHtml.match(/type="checkbox"/g) || []).length, 3, '取不到 DSH 的开关控件时使用内置开关')
assert.equal((sectionHtml.match(/ checked=""/g) || []).length, 2, '默认：显示侧边栏入口、显示会话顶部页签；密码不直接显示明文')
setUi({ ...getUi(), revealPasswords: true })
assert.equal((renderToString(h(SettingsSection)).match(/ checked=""/g) || []).length, 3)
setUi({ ...getUi(), revealPasswords: false })
assert.equal(registered.filter((r) => r.name === 'conversation.view').length, 2, '其他开关变化时页签不重复注册（避免正在使用的页签被重新挂载）')
assert.equal(registered.filter((r) => r.name === 'sidebar.panellist').length, 2, '导航入口同样只在「显示侧边栏入口」变化时重新注册')

// ---- 复制按钮：账号 / 密码使用不同图标；详情页为带文字的按钮
const btn = (props) => renderToString(h(CopyButton, props))
assert.match(btn({ title: '复制密码', icon: 'key' }), /<path d="M5\.5 9\.5a3 3 0 1 0 0-6/)
assert.match(btn({ title: '复制账号', icon: 'user' }), /<path d="M8 7\.5a2\.5 2\.5 0 1 0 0-5/)
assert.match(btn({ title: '复制' }), /<path d="M9\.5 5\.5V4a1\.5 1\.5 0 0 0-1\.5-1\.5/, 'other copy buttons keep the copy icon')
assert.match(btn({ title: '复制账号', icon: 'user', label: '复制账号' }), /class="dem-btn dem-btn-sm dem-copy-btn" title="复制账号" aria-label="复制账号"><svg[^>]*>[\s\S]*<\/svg>复制账号<\/button>/)
assert.doesNotMatch(btn({ title: '复制密码', icon: 'key' }), /dem-copy-btn/, 'without label the button stays icon-only')

// ---- page
const fetchBeforePage = fetchCalls.length
const page = renderToString(h(EnvPage, { ctx }))
assert.match(page, /环境管理/)
assert.match(page, /正在加载/)
assert.match(page, /dem-page-inner/)
assert.match(page, /新建环境/)
assert.match(page, /默认账号/)
// 从会话标题栏进入后需要能回到会话：标题左侧有「返回会话」按钮，点击回到会话面板（selectPanel(null)）
assert.match(page, /class="dem-iconbtn dem-page-back" title="返回会话" aria-label="返回会话"/)
assert.ok(page.indexOf('dem-page-back') < page.indexOf('dem-page-title'), '返回会话按钮位于标题左侧')
selectedPanels.length = 0
assert.equal(backToConversation(ctx), true)
assert.equal(selectedPanels.at(-1), null, '回到会话使用 null，而不是 "conversation"')
assert.equal(fetchCalls.length, fetchBeforePage, 'SSR must not fetch')

// ---- card (web components + linked host)
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const card = renderToString(h(EnvCard, { env: ENV, types: TYPES, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
// card account actions: copy username (1 button) + reveal (1) + copy password (1) per saved password
const acctBtns = (html) => (html.match(/title="复制账号"/g) || []).length + 2 * (html.match(/title="显示密码"/g) || []).length
assert.equal((card.match(/class="dem-comp-row"/g) || []).length, 4, '3 web components + 1 host')
const cardText = text(card)
assert.match(cardText, /Web devuser/)
assert.match(cardText, /后端 sopuser/)
assert.match(cardText, /Web admin/)
assert.equal((card.match(/dem-mask/g) || []).length, 6, '5 web/backend passwords + host password → 6 masks (tenant backend has none)')
assert.doesNotMatch(card, /同管理面/, 'web passwords are no longer inherited')
assert.match(card, /dem-src" title="密码来源：默认">默认</)
assert.equal((card.match(/<a /g) || []).length, 3, 'three urls')
assert.equal((card.match(/class="dem-host-chip"/g) || []).length, 1, 'business component shows its host chip')
assert.equal((card.match(/复制登录命令：ssh root@1\.1\.1\.1"/g) || []).length, 4, 'host chip + host row offer the ssh command (title + aria-label each; default port 22 omitted)')
assert.match(cardText, /主机 1\.1\.1\.1:22/)
assert.match(cardText, /运行 业务面/, 'host row lists the components running on it')
assert.equal((card.match(/<button/g) || []).length, 3 * 3 + 1 + 2 + 3 + acctBtns(card), 'per url: inapp/external/copy; host chip copy; host row: login command + address; per account: copy username / reveal / copy password; plus detail/edit/delete')
assert.ok(acctBtns(card) >= 3 * 3, 'every account with a saved password offers copy username, reveal and copy password on the card')
assert.equal((card.match(/title="显示密码"/g) || []).length, (card.match(/title="复制密码"/g) || []).length, 'one reveal button per copy-password button')
// 卡片上的复制按钮仅图标：复制账号 = 人像，复制密码 = 钥匙，其余 = 复制
assert.doesNotMatch(card, /dem-copy-btn/, 'cards keep icon-only buttons')
assert.equal((card.match(/d="M8 7\.5a2\.5 2\.5 0 1 0 0-5/g) || []).length, (card.match(/title="复制账号"/g) || []).length, '复制账号按钮使用人像图标')
assert.equal((card.match(/d="M5\.5 9\.5a3 3 0 1 0 0-6/g) || []).length, (card.match(/title="复制密码"/g) || []).length, '复制密码按钮使用钥匙图标')
assert.match(card, /class="dem-envcard-tags"/, 'tags render on their own row')
assert.doesNotMatch(card.match(/<div class="dem-envcard-head">[\s\S]*?<\/div>/)[0], /dem-badge-tag/, 'tags are no longer inside the title row')
assert.doesNotMatch(card, /adminpw/)
assert.doesNotMatch(card, /未配置地址/)
assert.match(cardText, /更新于 /)
assert.match(cardText, /1 个历史版本/)
// host + web console card
const scard = renderToString(h(EnvCard, { env: SERVER, types: TYPES, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
const scardText = text(scard)
assert.equal((scard.match(/class="dem-comp-row"/g) || []).length, 2, 'host + Web 控制台')
assert.match(scard, /192\.168\.1\.53/)
assert.match(scard, /DNS \/ DHCP/)
assert.doesNotMatch(scardText, /登录方式/)
assert.match(scardText, /系统账号 root/)
assert.match(scard, /复制登录命令：ssh root@192\.168\.1\.53/)
assert.match(scard, /复制主机地址/)
assert.match(scard, /192\.168\.1\.53:8443/, 'Web 控制台 address is a web url')
assert.match(scard, /title="所在主机：192\.168\.1\.53/)
assert.match(scardText, /运行 Web 控制台/)
assert.doesNotMatch(scard, /未配置地址|在应用内打开控制台/)
assert.equal((scard.match(/<button/g) || []).length, 2 + 4 + 3 + acctBtns(scard), 'host: cmd + address; console url: inapp/external/copy + host chip; per account actions; plus detail/edit/delete')
// rdp host without any web ui
const rcard = renderToString(h(EnvCard, { env: RDP, types: TYPES, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
assert.match(rcard, /10\.0\.0\.1:3390/)
assert.match(rcard, /复制登录命令：ssh administrator@10\.0\.0\.1 -p 3390/)
assert.doesNotMatch(rcard, /控制台|jump\.example\.com|在应用内/)
assert.match(rcard, /无密码/)
assert.equal((rcard.match(/<button/g) || []).length, 2 + 3 + (rcard.match(/title="复制账号"/g) || []).length, 'host: cmd + address; copy username only (no password saved); plus detail/edit/delete')
assert.doesNotMatch(rcard, /title="复制密码"|title="显示密码"/, 'no password buttons when the host has no password')
// many tags never hide the name
const tagged = renderToString(h(EnvCard, { env: { ...RDP, tags: ['A项目', 'B项目', '测试环境', '开发环境', '生产环境', '紧急', '长期'] }, types: TYPES, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
assert.match(tagged, /<span class="dem-envcard-name"[^>]*>跳板机<\/span>/, 'name is still rendered with 7 tags')
assert.equal((tagged.match(/class="dem-badge dem-badge-tag"/g) || []).length, 7)
const mcard = renderToString(h(EnvCard, { env: MIXED, types: TYPES, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
assert.match(mcard, /未配置地址/)
assert.match(mcard, /10\.0\.0\.9/)
assert.equal((mcard.match(/class="dem-comp-row"/g) || []).length, 2)
// 设置「密码直接显示明文」后：卡片不再出现「显示密码」按钮，复制密码按钮保留
const plainCard = renderToString(h(EnvCard, { env: ENV, types: TYPES, revealPasswords: true, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
assert.doesNotMatch(plainCard, /title="显示密码"/)
assert.equal((plainCard.match(/title="复制密码"/g) || []).length, 6)
assert.doesNotMatch(plainCard, /class="dem-mask"/)

// ---- detail
const detail = renderToString(h(EnvDetail, { env: ENV, types: TYPES, onBack() {}, onEdit() {}, onDeleted() {}, onOpen() {}, onOpenInApp() {} }))
assert.match(detail, /环境内容/)
assert.equal((detail.match(/<a class="dem-url" href="http:\/\/1\.1\.1\.1:31943\/" target="_blank" rel="noopener noreferrer"/g) || []).length, 1, 'detail 地址 is a link (opens in the browser like the card address)')
assert.equal((detail.match(/class="dem-comp"/g) || []).length, 4, '3 web components + host')
assert.equal((detail.match(/Web 登录/g) || []).length, 3)
assert.equal((detail.match(/后端账号/g) || []).length, 3)
assert.equal((detail.match(/dem-secret-value dem-masked/g) || []).length, 6, '5 web/backend passwords + host password')
assert.doesNotMatch(detail, /adminpw|be-default|rootpw/)
assert.match(detail, /dem-comp-key">admin/)
assert.match(detail, /dem-comp-key">tenant/)
assert.match(detail, /dem-comp-key">server/)
assert.equal((detail.match(/<\/svg>打开<\/button>/g) || []).length, 3, 'one primary 打开 button per web component')
// 详情页的账号操作是带文字的按钮：复制账号（3 个 Web + 3 个后端 + 主机系统账号）/ 显示密码 / 复制密码（5 个 Web / 后端密码 + 主机密码）
assert.equal((detail.match(/<\/svg>复制账号<\/button>/g) || []).length, 7, '复制账号 buttons carry text')
assert.equal((detail.match(/<\/svg>显示密码<\/button>/g) || []).length, 6, '显示密码 buttons carry text')
assert.equal((detail.match(/<\/svg>复制密码<\/button>/g) || []).length, 6, '复制密码 buttons carry text')
assert.match(detail, /title="复制账号" aria-label="复制账号"><svg[^>]*>(?:(?!<\/svg>)[\s\S])*M8 7\.5a2\.5 2\.5 0 1 0 0-5/, '复制账号 uses the user icon')
assert.match(detail, /title="复制密码" aria-label="复制密码"><svg[^>]*>(?:(?!<\/svg>)[\s\S])*M5\.5 9\.5a3 3 0 1 0 0-6/, '复制密码 uses the key icon')
const plainDetail = renderToString(h(EnvDetail, { env: ENV, types: TYPES, revealPasswords: true, onBack() {}, onEdit() {}, onDeleted() {}, onOpen() {}, onOpenInApp() {} }))
assert.doesNotMatch(plainDetail, /显示密码|隐藏密码/, 'plaintext mode has no reveal button')
assert.equal((plainDetail.match(/<\/svg>复制密码<\/button>/g) || []).length, 6)
assert.match(detail, /所在主机/)
assert.match(detail, /1\.1\.1\.1:22/)
assert.match(detail, /复制登录命令：ssh root@1\.1\.1\.1/)
assert.match(detail, /运行内容/)
assert.match(detail, /返回环境列表/)
assert.match(detail, /版本历史/)
assert.match(detail, /备注/)
const sdetail = renderToString(h(EnvDetail, { env: SERVER, types: TYPES, onBack() {}, onEdit() {}, onDeleted() {}, onOpen() {}, onOpenInApp() {} }))
assert.equal((sdetail.match(/class="dem-comp"/g) || []).length, 2, 'host + Web 控制台')
assert.match(sdetail, /<code>ssh root@192\.168\.1\.53<\/code>/)
assert.match(sdetail, /dem-cmd/)
assert.match(sdetail, /系统账号/)
assert.match(sdetail, /••••••••/)
assert.match(sdetail, /Web 控制台/, 'the console is a separate web component')
assert.match(sdetail, /所在主机/)
assert.match(sdetail, /运行内容/)
const rdetail = renderToString(h(EnvDetail, { env: RDP, types: TYPES, onBack() {}, onEdit() {}, onDeleted() {}, onOpen() {}, onOpenInApp() {} }))
assert.doesNotMatch(rdetail, /Web 控制台/)
assert.match(rdetail, /<code>ssh administrator@10\.0\.0\.1 -p 3390<\/code>/)
assert.match(rdetail, /未设置/)
const emptyDetail = renderToString(h(EnvDetail, { env: { ...SERVER, components: [] }, types: TYPES, onBack() {}, onEdit() {}, onDeleted() {}, onOpen() {}, onOpenInApp() {} }))
assert.match(emptyDetail, /尚无内容/)

// ---- form
const noop = async () => {}
const newFormHtml = renderToString(h(EnvForm, { settings: SETTINGS, types: TYPES, onSaved: noop, onCancel() {} }))
assert.match(newFormHtml, /新建环境/)
assert.match(newFormHtml, /环境内容/)
assert.equal((newFormHtml.match(/class="dem-comp-editor"/g) || []).length, 1, 'new env starts with exactly one host component')
assert.match(newFormHtml, /dem-add/)
assert.match(newFormHtml, /添加内容/)
assert.doesNotMatch(newFormHtml, /可任意组合|没有必填项/, 'redundant hint removed from the section header')
const labels = (html) => [...html.matchAll(/dem-field-label">([^<]*)/g)].map((m) => m[1]).filter((s) => s !== '*')
assert.deepEqual(labels(newFormHtml), ['环境标识', '环境名称', '当前版本', '标签', '备注', '主机地址', '端口', '系统账号', '密码', '服务说明'])
assert.equal((newFormHtml.match(/<option/g) || []).length, 5 + 5, 'type select (5 builtins) + add-type select (5)')
assert.equal((newFormHtml.match(/required=""/g) || []).length, 3, 'id, name, host')
assert.doesNotMatch(newFormHtml, /管理面地址|业务面地址|Web 控制台地址/)
assert.match(newFormHtml, /value="server" selected=""/)
assert.match(newFormHtml, /placeholder="192.168.1.53 \/ dns.internal.example.com"/)
assert.doesNotMatch(newFormHtml, /placeholder="admin"|placeholder="sopuser"/, 'new env starts with a host component: no web account fields yet')
assert.match(newFormHtml, /placeholder="root"/)
const editHtml = renderToString(h(EnvForm, { initial: ENV, settings: SETTINGS, types: TYPES, onSaved: noop, onCancel() {} }))
assert.match(editHtml, /编辑环境/)
assert.match(editHtml, /disabled=""/)
assert.equal((editHtml.match(/class="dem-comp-editor"/g) || []).length, 4)
const editorsOf = (html) => html.split('class="dem-comp-editor"').slice(1)
assert.deepEqual(labels(editorsOf(editHtml)[1]), ['地址', '所在主机', 'Web 账号', 'Web 密码', '后端账号', '后端密码'])
assert.deepEqual(labels(editorsOf(editHtml)[3]), ['主机地址', '端口', '系统账号', '密码', '服务说明'])
assert.match(editHtml, /清除自设密码/); assert.doesNotMatch(editHtml, /同管理面/)
assert.match(editHtml, /清除自设密码，恢复默认/, 'host with a saved password offers reset-to-default')
assert.match(editHtml, /value="devuser"/)
assert.doesNotMatch(editHtml, /<input[^>]*value="admin"/, 'default usernames are not written into the inputs (placeholder instead)')
assert.doesNotMatch(editHtml, /adminpw/)
assert.match(editHtml, /value="1\.1\.1\.1:31943\/"/, 'scheme is stripped from the text input (it lives in the scheme select)')
assert.match(editHtml, /value="http" selected=""/)
assert.match(editHtml, /留空保持不变/)
assert.doesNotMatch(editHtml, /留空则同管理面"/)
// 所在主机 select: lists the host component by key and keeps the saved link
assert.match(editorsOf(editHtml)[1], /<option value="server" selected="">主机\s*1\.1\.1\.1:22<\/option>/)
assert.match(editorsOf(editHtml)[0], /<option value="" selected="">不关联<\/option>/)
assert.doesNotMatch(editorsOf(editHtml)[3], /所在主机/, 'host items have no 所在主机 select')
// required markers come from the type configuration: web types need url; passwords already saved or inherited are not required
assert.equal((editHtml.match(/required=""/g) || []).length, 1 + 3 + 1, 'name (id is disabled on edit) + 3 urls + host address; passwords already saved are not required')
assert.doesNotMatch(editHtml, /type="password"[^>]*required=""/, 'no password input is required on edit when a password is saved')
assert.deepEqual(requiredOf(TYPES, 'admin'), { url: true, webPassword: true })
assert.deepEqual(requiredOf(TYPES, 'console'), { url: true })
assert.deepEqual(requiredOf(TYPES, 'server'), { host: true })
assert.deepEqual(requiredOf([{ key: 'x', label: 'X', category: 'server' }], 'x'), DEFAULT_REQUIRED.server, 'falls back to category defaults when a type has no required config')
// a new env whose only component is a web type must provide its own Web password (nothing to inherit from)
const tenantOnlyEnv = { ...ENV, components: [{ ...ENV.components[2], hostKey: undefined, host: undefined, web: { username: 'admin', usernameSource: 'default', hasPassword: false, passwordSource: 'none' } }] }
const newWebForm = renderToString(h(EnvForm, { initial: tenantOnlyEnv, settings: SETTINGS, types: TYPES, onSaved: noop, onCancel() {} }))
const tenantOnly = editorsOf(newWebForm)[0] || ''
assert.doesNotMatch(tenantOnly, /同管理面/, 'no inheritance hints')
assert.equal((tenantOnly.match(/type="password"[^>]*required=""/g) || []).length, 1, 'Web password without a saved value is required')
assert.equal((tenantOnly.match(/required=""/g) || []).length, 2, 'tenant-only env: url + Web password required')
assert.match(tenantOnly, /<option value="" selected="">不关联<\/option>/, 'no host to link → only 不关联')
// relaxing a type in 类型管理 removes the markers
const relaxedTypes = TYPES.map((t) => (t.key === 'tenant' ? { ...t, required: {} } : t))
const relaxedHtml = renderToString(h(EnvForm, { initial: ENV, settings: SETTINGS, types: relaxedTypes, onSaved: noop, onCancel() {} }))
assert.equal((editorsOf(relaxedHtml)[2].match(/required=""/g) || []).length, 0, 'tenant editor has no required field once the type no longer requires any')
const hostEdit = renderToString(h(EnvForm, { initial: RDP, settings: SETTINGS, types: TYPES, onSaved: noop, onCancel() {} }))
assert.deepEqual(labels(hostEdit), ['环境标识', '环境名称', '当前版本', '版本变更说明', '标签', '备注', '主机地址', '端口', '系统账号', '密码', '服务说明'])
assert.match(hostEdit, /value="10.0.0.1"/)
assert.match(hostEdit, /value="3390"/)
assert.match(hostEdit, /value="administrator"/)
const customSettings = renderToString(h(EnvForm, { initial: ENV, settings: { ...SETTINGS, webUsername: 'ops', backendUsername: 'svc', serverUsername: 'adminuser' }, types: TYPES, onSaved: noop, onCancel() {} }))
assert.match(customSettings, /placeholder="ops"/)
assert.match(customSettings, /placeholder="svc"/)
assert.doesNotMatch(customSettings, /placeholder="admin"|placeholder="sopuser"/)
// extended types are rendered from the type list
const extTypes = TYPES.concat([{ key: 'bastion', label: '堡垒机', category: 'server', builtin: false }])
assert.match(renderToString(h(EnvForm, { settings: SETTINGS, types: extTypes, onSaved: noop, onCancel() {} })), /<option value="bastion">堡垒机<\/option>/)

// ---- buildInput
const form = newForm()
Object.assign(form, { id: 'DNS2', name: '备份主机', version: '', tags: '基础设施, 机房A' })
Object.assign(form.components[0], { host: 'backup.internal:2222', service: '备份 / rsync', serverPassword: 'Bk-pw-1', port: '' })
const created = buildInput(form, TYPES, true)
assert.equal(created.id, 'dns2')
assert.equal(created.name, '备份主机')
assert.deepEqual(created.tags, ['基础设施', '机房A'])
assert.equal(created.components.length, 1)
assert.deepEqual(created.components[0], { type: 'server', host: 'backup.internal:2222', service: '备份 / rsync', serverPassword: 'Bk-pw-1' })
assert.equal(created.changeNote, undefined)
assert.equal(created.note, undefined)
// new env: host + business app on that host (bare ip:port → http://, link by submission order #1)
const form2 = newForm()
Object.assign(form2, { id: 'app', name: '应用环境' })
Object.assign(form2.components[0], { host: '1.1.1.1', port: '22', serverPassword: 'pw' })
form2.components.push(Object.assign(newItem('business'), { url: '1.1.1.1:31943', hostKey: '#1', webPassword: 'bizpw' }))
const created2 = buildInput(form2, TYPES, true)
assert.deepEqual(created2.components[0], { type: 'server', host: '1.1.1.1', port: 22, serverPassword: 'pw' })
assert.deepEqual(created2.components[1], { type: 'business', url: 'http://1.1.1.1:31943', hostKey: '#1', webPassword: 'bizpw' })
form2.components[1].scheme = 'https'
form2.components[1].hostKey = ''
assert.equal(buildInput(form2, TYPES, true).components[1].url, 'https://1.1.1.1:31943', 'scheme select is applied to bare addresses')
assert.equal('hostKey' in buildInput(form2, TYPES, true).components[1], false, 'empty link is omitted on create')
form2.components[1].url = 'https://already.example.com/x'
assert.equal(buildInput(form2, TYPES, true).components[1].url, 'https://already.example.com/x', 'a full url keeps its own scheme')
const editForm = formFromEnv(ENV, TYPES)
editForm.changeNote = ''
const edited = buildInput(editForm, TYPES, false)
assert.deepEqual(edited.components.map((c) => c.key), ['admin', 'business', 'tenant', 'server'])
assert.deepEqual(edited.components[0], { key: 'admin', type: 'admin', name: '', url: 'https://admin.dev.example.com/', hostKey: '', webUsername: '', backendUsername: '' })
assert.deepEqual(edited.components[1], { key: 'business', type: 'business', name: '', url: 'http://1.1.1.1:31943/', hostKey: 'server', webUsername: 'devuser', backendUsername: '' })
assert.deepEqual(edited.components[3], { key: 'server', type: 'server', name: '', host: '1.1.1.1', port: 22, service: '应用服务器', serverUsername: '' })
assert.equal(edited.changeNote, '')
editForm.components[0].clearWeb = true
editForm.components[1].webPassword = 'newpw'
editForm.components[1].hostKey = ''
const edited2 = buildInput(editForm, TYPES, false)
assert.equal(edited2.components[0].webPassword, '')
assert.equal(edited2.components[1].webPassword, 'newpw')
assert.equal(edited2.components[1].hostKey, '', 'clearing the link on edit sends an empty string')
assert.equal('webPassword' in edited2.components[2], false)
const rdpForm = formFromEnv(RDP, TYPES)
assert.deepEqual(buildInput(rdpForm, TYPES, false).components[0], { key: 'server', type: 'server', name: '', host: '10.0.0.1', port: 3390, service: '', serverUsername: 'administrator' })
rdpForm.components[0].port = ''
assert.equal(buildInput(rdpForm, TYPES, false).components[0].port, '', 'clearing port on edit sends empty string')
const dnsForm = formFromEnv(SERVER, TYPES)
assert.equal(dnsForm.components[0].hasServer, true)
assert.equal(dnsForm.components[0].serverUsername, '', 'default username is not pre-filled')
dnsForm.components[0].clearServer = true
assert.equal(buildInput(dnsForm, TYPES, false).components[0].serverPassword, '')
assert.equal(componentItem(ENV.components[1], TYPES).hasWeb, true, 'business has its own Web password')
assert.equal(componentItem(ENV.components[1], TYPES).hasBackend, false, 'backend password from the default is not a custom value')
assert.equal(componentItem(ENV.components[0], TYPES).hasWeb, true)
assert.equal(componentItem(ENV.components[1], TYPES).url, '1.1.1.1:31943/')
assert.equal(componentItem(ENV.components[1], TYPES).scheme, 'http')
assert.equal(componentItem(ENV.components[1], TYPES).hostKey, 'server')
assert.equal(componentItem({ key: 'x', type: 'business', url: 'https://a.b/c', web: { username: 'u', usernameSource: 'custom' } }, TYPES).webUsername, 'u')
assert.equal(componentItem({ key: 'x', type: 'business', url: 'https://a.b/c', web: { username: 'u', usernameSource: 'custom' } }, TYPES).scheme, 'https')
assert.equal(componentItem({ key: 'x', type: 'business', url: 'https://a.b/c', web: { username: 'u', usernameSource: 'custom' } }, TYPES).url, 'a.b/c')
const item = newItem('admin')
assert.match(item.key, /^new-\d+$/)
assert.equal(item.type, 'admin')
assert.equal(item.scheme, 'http')

// ---- serverLoginCommand (component-level)
assert.equal(serverLoginCommand(SERVER.components[0]), 'ssh root@192.168.1.53')
assert.equal(serverLoginCommand({ host: 'h', port: 2222, account: { username: 'ops' } }), 'ssh ops@h -p 2222')
assert.equal(serverLoginCommand({ host: 'h', port: 22 }), 'ssh root@h')
assert.equal(serverLoginCommand(RDP.components[0]), 'ssh administrator@10.0.0.1 -p 3390')
assert.equal(serverLoginCommand({ host: 'h', consoleUrl: 'https://c.example.com' }), 'ssh root@h', 'legacy web access degrades to ssh')
assert.equal(serverLoginCommand({ host: '[fe80::1]', port: 2222, account: { username: 'ops' } }), 'ssh ops@fe80::1 -p 2222')
assert.equal(serverLoginCommand({}), '')

// ---- search / stats
assert.ok(matches(ENV, 'devuser'))
assert.ok(matches(ENV, '租户面'))
assert.ok(matches(ENV, 'ADMIN.DEV'))
assert.ok(!matches(ENV, 'adminpw'))
assert.ok(matches(ENV, '1.1.1.1:22'), 'search matches the linked host summary')
assert.ok(matches(ENV, '应用服务器'))
assert.ok(matches(SERVER, '192.168.1.53'))
assert.ok(matches(SERVER, 'dns dhcp'))
assert.ok(matches(SERVER, '主机'))
assert.ok(!matches(MIXED, '192.168'))


// ---- settings dialog
const dlg = renderToString(h(SettingsDialog, { settings: SETTINGS, onClose() {}, onSaved: noop }))
assert.match(dlg, /role="dialog"/)
assert.match(dlg, /管理面 \/ 业务面 \/ 租户面/)
assert.match(dlg, /默认 Web 账号/)
assert.match(dlg, /默认后端账号/)
assert.match(dlg, /默认后端密码/)
assert.match(dlg, /主机/)
assert.match(dlg, /默认主机账号/)
assert.match(dlg, /默认主机密码/)
assert.match(dlg, /placeholder="root"/)
assert.match(dlg, /留空恢复 root/)
assert.match(dlg, /清除默认后端密码/)
assert.doesNotMatch(dlg, /清除默认主机密码/, 'no clear checkbox when no default host password')
assert.match(renderToString(h(SettingsDialog, { settings: { ...SETTINGS, hasDefaultServerPassword: true }, onClose() {}, onSaved: noop })), /清除默认主机密码/)
assert.doesNotMatch(dlg, /服务器/, 'server kind renamed to 主机 in UI text')

// ---- 类型管理 dialog
const tdlg = renderToString(h(TypesDialog, { types: TYPES, deleted: [{ key: 'server', label: '主机', category: 'server' }], onClose() {}, onSaved: noop }))
assert.match(tdlg, /role="dialog"/)
assert.match(tdlg, /aria-label="类型管理"/)
assert.match(tdlg, /环境内容类型/)
assert.equal((tdlg.match(/class="dem-type-row(?![-a-z])/g) || []).length, 6, '5 types + 1 deleted builtin row')
assert.equal((tdlg.match(/>内置<\/span>/g) || []).length, 2, 'builtin badge on 主机 and on its deleted row')
assert.equal((tdlg.match(/删除此类型/g) || []).length, 10, 'every type (builtin included) can be deleted: title + aria-label × 5')
assert.match(tdlg, /已删除的内置类型/); assert.match(tdlg, />恢复<\/button>/)
assert.match(tdlg, /任何类型都可以删除/)
assert.match(tdlg, /新增类型/)
assert.match(tdlg, /必填：<!-- -->地址、Web 密码/)
assert.match(tdlg, /必填：<!-- -->主机地址<\/div>/)
assert.match(tdlg, /Web 控制台/)
assert.doesNotMatch(tdlg, /Web 控制台地址/, 'consoleUrl field is gone')
const custom = TYPES.concat([{ key: 'bastion', label: '堡垒机', category: 'server', builtin: false, required: { host: true, port: true } }])
const tdlgCustom = renderToString(h(TypesDialog, { types: custom, onClose() {}, onSaved: noop }))
assert.equal((tdlgCustom.match(/class="dem-type-row"/g) || []).length, 6)
assert.equal((tdlgCustom.match(/删除此类型/g) || []).length, 12, 'title + aria-label on all 6 types')
assert.match(tdlgCustom, /必填：<!-- -->主机地址、端口/)
assert.equal((tdlgCustom.match(/>内置<\/span>/g) || []).length, 1)
assert.equal((tdlgCustom.match(/>恢复<\/button>/g) || []).length, 0, 'no deleted section without deleted types')
const noTypesForm = renderToString(h(EnvForm, { settings: SETTINGS, types: [], onSaved: noop, onCancel() {} }))
assert.match(noTypesForm, /暂无可用类型/); assert.doesNotMatch(noTypesForm, /添加内容/, 'no add button without types')
assert.deepEqual(TYPE_FIELDS.web, ['url', 'webUsername', 'webPassword', 'backendUsername', 'backendPassword'])
assert.equal(FIELD_LABELS.host, '主机地址')

// ---- panel
const panel = renderToString(h(EnvPanel, { ctx }))
assert.match(panel, /环境管理/)
assert.match(panel, /dem-skeleton/)
assert.match(panel, /完整页面/)

// ---- navigation helpers
windowOpenCalls.length = 0
assert.equal(jump(ctx, 'https://x.example.com', false), true)
assert.deepEqual(opened.at(-1), { kind: 'browser', opts: { params: { url: 'https://x.example.com' } } })
assert.equal(jump(ctx, 'https://x.example.com', true), false)
assert.deepEqual(windowOpenCalls.at(-1), { url: 'https://x.example.com', target: '_blank', features: 'noopener,noreferrer' })
assert.equal(jump(ctx, '', false), false)
assert.equal(jumpInAppFromPage({ ...ctx, layout: { ...ctx.layout, panelInfo: { getSnapshot: () => ({ activePanelId: 'env-manager' }) } } }, 'https://y.example.com'), true)
assert.equal(selectedPanels.at(-1), null, '应用内打开后回到会话面板（selectPanel(null)）')
selectedPanels.length = 0
assert.equal(jumpInAppFromPage(ctx, 'https://y.example.com'), true)
assert.equal(selectedPanels.length, 0, '已在会话面板时不再切换')
assert.equal(jumpInAppFromPage({ layout: ctx.layout }, 'https://z.example.com'), false)
assert.equal(openPanel(ctx, 's9'), true)
assert.deepEqual(opened.at(-1), { sessionId: 's9', kind: 'env-manager', opts: undefined })
assert.equal(openMainPage(ctx), true)
assert.equal(selectedPanels.at(-1), 'env-manager')

// ---- api helpers (Host wraps responses as { ok: true, result })
fetchCalls.length = 0
const list = await fetchEnvs()
assert.deepEqual(list.envs.map((e) => e.id), ['dev', 'dns', 'jump', 'prod'])
assert.equal(list.settings.backendUsername, 'sopuser')
assert.deepEqual(list.types.map((t) => t.key), ['server', 'admin', 'business', 'tenant', 'console'])
assert.equal(fetchCalls[0].init.cache, 'no-store')
const accounts = await getAccounts('dns')
assert.deepEqual(accounts, SERVER_ACCOUNTS)
assert.equal((await api('/envs/dev/secrets')).accounts.admin.web.password, 'adminpw')
const saved = await saveSettings({ webUsername: 'ops' })
assert.equal(saved.webUsername, 'ops')
const last = fetchCalls.at(-1)
assert.equal(last.init.method, 'POST')
assert.equal(last.init.headers['content-type'], 'application/json')
assert.deepEqual(JSON.parse(last.init.body), { webUsername: 'ops' })
await assert.rejects(api('/nope'), /not found/)
const typeAfterSave = await saveType('bastion', { label: '堡垒机', category: 'server', required: { host: true, port: true } })
assert.equal(typeAfterSave.types.at(-1).key, 'bastion'); assert.deepEqual(typeAfterSave.deleted, [])
assert.equal(fetchCalls.at(-1).init.method, 'POST')
assert.deepEqual(JSON.parse(fetchCalls.at(-1).init.body), { label: '堡垒机', category: 'server', required: { host: true, port: true } })
const typeAfterDelete = await deleteType('bastion')
assert.equal(typeAfterDelete.types.some((t) => t.key === 'bastion'), false); assert.deepEqual(typeAfterDelete.deleted, [])
assert.equal(fetchCalls.at(-1).init.method, 'DELETE')
const typeAfterRestore = await restoreType('server')
assert.deepEqual(typeAfterRestore.types.map((t) => t.key), ['server', 'admin', 'business', 'tenant', 'console']); assert.deepEqual(typeAfterRestore.deleted, [])
assert.equal(fetchCalls.at(-1).url, '/api/env-manager/types/server/restore'); assert.equal(fetchCalls.at(-1).init.method, 'POST')
const typesState = await getTypes()
assert.deepEqual(typesState, { types: TYPES, deleted: [] })
assert.equal(newForm([]).components.length, 0, 'no host type → new env starts empty')
assert.equal(newForm(TYPES).components.length, 1)

// ---- time
const now = new Date()
const pad = (n) => String(n).padStart(2, '0')
assert.equal(formatTime(new Date(now.getFullYear(), 11, 1, 9, 5).toISOString()), '12-01 09:05')
assert.equal(formatTime(''), '—')

// ---- 分类筛选：「名:值」标签是筛选维度（「分类」下拉逐级选择，已选路径单独一行），普通标签只展示
const { parseTag, tagDimensions, hasTag } = mod.__internals
assert.deepEqual(parseTag('环境:开发'), { name: '环境', value: '开发' })
assert.deepEqual(parseTag('项目：A 项目'), { name: '项目', value: 'A 项目' }, 'full-width colon + trimming')
assert.deepEqual(parseTag('a:b:c'), { name: 'a', value: 'b:c' }, 'split at the first colon')
assert.equal(parseTag('生产'), null); assert.equal(parseTag('环境:'), null); assert.equal(parseTag(':开发'), null); assert.equal(parseTag(':'), null); assert.equal(parseTag('  :  '), null); assert.equal(parseTag(7), null)
const dimEnvs = [
  { id: 'a', tags: ['生产', '环境:开发', '项目:B', '环境:开发'] },
  { id: 'b', tags: ['环境:测试', '项目:A'] },
  { id: 'c', tags: ['环境：开发', '项目:A', '内部'] },
  { id: 'd', tags: [] },
]
assert.deepEqual(tagDimensions(dimEnvs), [
  { name: '环境', values: [{ value: '测试', count: 1 }, { value: '开发', count: 2 }] },
  { name: '项目', values: [{ value: 'A', count: 2 }, { value: 'B', count: 1 }] },
], 'plain tags ignored, per-env duplicates counted once, full-width colon equals ASCII, values sorted zh')
assert.deepEqual(tagDimensions([{ tags: ['生产', 'x'] }]), [])
assert.equal(hasTag(dimEnvs[2], '环境', '开发'), true); assert.equal(hasTag(dimEnvs[0], '环境', '开发'), true); assert.equal(hasTag(dimEnvs[1], '环境', '开发'), false); assert.equal(hasTag(dimEnvs[0], '项目', 'A'), false); assert.equal(hasTag({ id: 'e' }, '环境', '开发'), false)
// 逐级筛选：条件的先后 = 标签名在环境里的书写顺序（取各环境中的平均位置），其次是出现的环境数，最后按名称
const mixed = [
  { id: 'm1', tags: ['构建:日构建', '环境:开发'] },
  { id: 'm2', tags: ['环境:开发', '构建:日构建'] },
  { id: 'm3', tags: ['环境:测试', '构建:B版本', '项目:A'] },
  { id: 'm4', tags: ['环境:生产', '构建:B版本', '项目:B'] },
  { id: 'm5', tags: ['环境:开发', '构建:B版本', '项目:A'] },
]
assert.deepEqual(dimensionOrder(dimEnvs), ['环境', '项目'], 'the tag name written first on every environment comes first')
assert.deepEqual(dimensionOrder(mixed), ['环境', '构建', '项目'], 'average written position decides: 环境 (0.2) before 构建 (0.8) before 项目 (2), even though one environment writes 构建 first')
assert.deepEqual(dimensionOrder([{ id: 't1', tags: ['甲:1', '乙:1'] }, { id: 't2', tags: ['甲:2', '乙:2'] }, { id: 't3', tags: ['丙:1', '丁:1'] }]), ['甲', '丙', '乙', '丁'], 'equal average position → the name on more environments first')
assert.deepEqual(dimensionOrder([{ tags: ['一:1'] }, { tags: ['二:1'] }]), ['二', '一'], 'same position and count → Chinese name order (pinyin); plain tags and empty lists are ignored')
assert.deepEqual(dimensionOrder([]), [])
const rowNames = (rows) => rows.map((d) => d.name)
const rowValues = (rows, name) => { const row = rows.find((d) => d.name === name); return row ? row.values.map((v) => v.value + ':' + v.count).sort() : undefined }
assert.deepEqual(rowNames(drillRows(mixed, [])), ['环境'], 'nothing selected → only the first condition is shown')
assert.deepEqual(rowValues(drillRows(mixed, []), '环境'), ['开发:3', '测试:1', '生产:1'], 'the first row lists its values over all environments')
assert.deepEqual(rowNames(drillRows([], [])), []); assert.deepEqual(rowNames(drillRows(mixed, undefined)), ['环境'])
const p1 = drillPick(mixed, [], '环境', '开发')
assert.deepEqual(p1, [{ name: '环境', value: '开发' }])
assert.deepEqual(rowNames(drillRows(mixed, p1)), ['环境', '构建'], 'choosing a value reveals the next condition')
assert.deepEqual(rowValues(drillRows(mixed, p1), '构建'), ['B版本:1', '日构建:2'], 'the new row only lists values that exist under 开发')
assert.deepEqual(rowValues(drillRows(mixed, p1), '环境'), ['开发:3', '测试:1', '生产:1'], 'a selected row keeps every value, so it can be switched in one click')
const p2 = drillPick(mixed, p1, '构建', '日构建')
assert.deepEqual(p2.map((s) => s.name + '=' + s.value), ['环境=开发', '构建=日构建'])
assert.deepEqual(rowNames(drillRows(mixed, p2)), ['环境', '构建'], 'no further row when nothing else exists in that range')
const pB = drillPick(mixed, p1, '构建', 'B版本')
assert.deepEqual(rowNames(drillRows(mixed, pB)), ['环境', '构建', '项目'], 'a third row appears once the second condition is chosen')
assert.deepEqual(rowValues(drillRows(mixed, pB), '项目'), ['A:1'])
const p3 = drillPick(mixed, pB, '项目', 'A')
assert.deepEqual(p3, [{ name: '环境', value: '开发' }, { name: '构建', value: 'B版本' }, { name: '项目', value: 'A' }])
assert.deepEqual(mixed.filter((e) => matchPath(e, p3)).map((e) => e.id), ['m5'], 'every chosen condition applies at the same time')
assert.deepEqual(rowValues(drillRows(mixed, p3), '构建'), ['B版本:1', '日构建:2'], 'a selected row is scoped to the rows above it only, not to the rows below')
assert.deepEqual(drillPick(mixed, p3, '环境', '生产'), [{ name: '环境', value: '生产' }, { name: '构建', value: 'B版本' }], 'switching an upper value keeps lower choices that still exist and drops the rest')
assert.deepEqual(drillPick(mixed, p3, '项目', 'B'), [{ name: '环境', value: '开发' }, { name: '构建', value: 'B版本' }, { name: '项目', value: 'B' }], 'picking another value of a condition replaces it in place')
assert.deepEqual(drillPick(mixed, [{ name: '环境', value: '生产' }, { name: '构建', value: 'B版本' }], '环境', '生产'), [], 'deselecting the first condition clears every condition below it')
assert.deepEqual(drillPick(mixed, p3, '构建', 'B版本'), [{ name: '环境', value: '开发' }], 'deselecting a middle condition clears the ones below it')
assert.deepEqual(rowValues(drillRows([{ id: 'x', tags: ['环境:开发'] }], p2), '构建'), ['日构建:0'], 'a chosen value that no longer exists on any environment stays visible with count 0')
const rowLabels = (html) => Array.from(html.matchAll(/class="dem-filter-label" title="([^"]+)">/g), (m) => m[1])
const chipTexts = (html) => Array.from(html.matchAll(/class="dem-chip[^"]*"[^>]*>([^<]+)<\/button>/g), (m) => m[1])
const barHtml = renderToString(h(FilterBar, { rows: drillRows(dimEnvs, []), path: [], onPick() {}, onClear() {} }))
assert.match(barHtml, /aria-label="按标签筛选"/)
assert.deepEqual(rowLabels(barHtml), ['环境'], 'one row per condition, labelled with the tag name; only the first condition before anything is selected')
assert.deepEqual(chipTexts(barHtml), ['测试', '开发'], 'one chip per value, merged under its condition')
assert.deepEqual(Array.from(barHtml.matchAll(/title="(\d+) 个环境"/g), (m) => m[1]), ['1', '2'], 'chips carry the environment count')
assert.equal(barHtml.includes('dem-filter-foot') || barHtml.includes('展开'), false, 'no footer and no expand button while nothing is selected')
assert.equal(barHtml.includes('生产') || barHtml.includes('内部'), false, 'plain tags never become chips')
assert.equal(CSS.includes('.dem-filterbar') || CSS.includes('.dem-filter-more'), false, 'the single-row bar and the expand button are gone')
assert.equal(CSS.includes('.dem-filter-row{display:flex;align-items:flex-start;gap:10px;min-width:0}'), true, 'each condition is its own row')
const path1 = drillPick(mixed, [], '环境', '开发')
const barActive = renderToString(h(FilterBar, { rows: drillRows(mixed, path1), path: path1, onPick() {}, onClear() {} }))
assert.deepEqual(rowLabels(barActive), ['环境', '构建'])
assert.equal((barActive.match(/dem-chip-on/g) || []).length, 1, 'exactly the selected value is highlighted')
assert.match(barActive, /class="dem-chip dem-chip-on" aria-pressed="true" title="3 个环境"[^>]*>开发<\/button>/, 'the selected chip carries its count')
assert.match(barActive, /class="dem-filter-clear"[^>]*>清除筛选/, 'a selected filter can be cleared in one click')
assert.equal(stepActive(path1, '环境', '开发'), true); assert.equal(stepActive(path1, '环境', '测试'), false); assert.equal(stepActive(path1, '构建', '开发'), false); assert.equal(stepActive([], '环境', '开发'), false); assert.equal(stepActive(undefined, '环境', '开发'), false)
const path3 = drillPick(mixed, drillPick(mixed, path1, '构建', 'B版本'), '项目', 'A')
assert.equal((renderToString(h(FilterBar, { rows: drillRows(mixed, path3), path: path3, onPick() {}, onClear() {} })).match(/dem-chip-on/g) || []).length, 3, 'one highlighted chip per selected condition')
const tagsField = renderToString(h(EnvForm, { initial: newForm(TYPES), settings: DEFAULT_SETTINGS, types: TYPES, onSaved() {}, onCancel() {} }))
assert.match(tagsField, /逗号分隔；「名:值」形式的标签可用于筛选/)
assert.match(tagsField, /placeholder="例如 生产, 华东, 环境:开发, 项目:A"/)

// ---- connectivity: overall / detail text / badge / line / card / detail / api
const ci = mod.__internals
assert.equal(ci.overallOf(null), null)
assert.deepEqual(ci.overallOf({ results: [], summary: {} }), { state: 'none', label: '无可测内容' })
assert.deepEqual(ci.overallOf({ results: [{}], summary: { ok: 2, fail: 0, skip: 1 } }), { state: 'ok', label: '全部可达' })
assert.deepEqual(ci.overallOf({ results: [{}, {}], summary: { ok: 1, fail: 1 } }), { state: 'warn', label: '部分不可达' })
assert.deepEqual(ci.overallOf({ results: [{}, {}, {}], summary: { fail: 2, error: 1 } }), { state: 'warn', label: '部分不可达' })
assert.deepEqual(ci.overallOf({ results: [{}, {}], summary: { fail: 2 } }), { state: 'fail', label: '全部不可达' })
assert.deepEqual(ci.overallOf({ results: [{}], summary: { ok: 1, warn: 1 } }), { state: 'warn', label: '可达，证书有提醒' })
assert.deepEqual(ci.overallOf({ results: [{}], summary: { ok: 2, error: 1 } }), { state: 'warn', label: '可达，有服务报错' })
assert.equal(ci.checkDetail({ state: 'ok', category: 'web', status: 200, ms: 86 }), 'HTTP 200 · 86 ms')
assert.equal(ci.checkDetail({ state: 'warn', category: 'web', status: 200, ms: 86, tlsError: '证书已过期' }), 'HTTP 200 · 86 ms（证书已过期）')
assert.equal(ci.checkDetail({ state: 'warn', category: 'web', status: 200, ms: 5, message: '该地址提供的是 HTTP 服务，应使用 http:// 而不是 https://' }), 'HTTP 200 · 5 ms（该地址提供的是 HTTP 服务，应使用 http:// 而不是 https://）')
assert.equal(ci.checkDetail({ state: 'warn', category: 'web', ms: 9, tlsError: '证书链不受信任', message: 'TLS 可以连接，但常规 HTTPS 请求失败（对方可能只支持较旧的 TLS 版本或加密套件）' }), 'TLS 可以连接，但常规 HTTPS 请求失败（对方可能只支持较旧的 TLS 版本或加密套件）（证书链不受信任）')
assert.equal(ci.checkDetail({ state: 'fail', code: 'EACCES', message: '连接被本机拒绝（防火墙或安全软件禁止 DeepSeek Harness 访问该地址或端口）' }), '连接被本机拒绝（防火墙或安全软件禁止 DeepSeek Harness 访问该地址或端口）')
assert.equal(ci.checkDetail({ state: 'ok', category: 'server', ms: 23 }), 'SSH 端口可连 · 23 ms')
assert.equal(ci.checkDetail({ state: 'error', status: 502, ms: 12 }), 'HTTP 502 · 12 ms（服务返回错误）')
assert.equal(ci.checkDetail({ state: 'fail', message: '域名无法解析' }), '域名无法解析')
const badge = (check, checking) => renderToString(h(ci.CheckBadge, { check, checking }))
assert.equal(badge(null, false), '', 'untested env renders no badge')
assert.match(badge(null, true), /测试中…/)
assert.match(badge(CHECK_FIXTURE('dev'), false), /dem-check-warn"[^>]*>[^<]*<span class="dem-check-dot"><\/span>部分不可达/)
assert.match(badge({ checkedAt: '2026-12-03T07:51:49.000Z', results: [{}], summary: { fail: 1 } }, false), /dem-check-fail"/)
assert.ok(badge({ checkedAt: '2026-12-03T07:51:49.000Z', results: [{}], summary: { fail: 1 } }, false).includes('title="最近测试：' + new Date('2026-12-03T07:51:49.000Z').toLocaleTimeString('zh-CN', { hour12: false }) + '（从本机测试，仅表示网络可达，不验证账号密码）"'))
const line = (result) => text(renderToString(h(ci.CheckLine, { result })))
assert.equal(line(undefined), ''); assert.equal(line({ state: 'skip', message: '未配置地址' }), '')
assert.match(line({ state: 'ok', category: 'web', status: 200, ms: 5 }), /连通性\s+HTTP 200 · 5 ms/)
assert.match(line({ state: 'fail', category: 'server', message: '连接超时' }), /连通性\s+连接超时/)
assert.match(renderToString(h(ci.CheckLine, { result: { state: 'error', status: 502, ms: 9 } })), /dem-check-warn/)
// 回归：复选框标签不得复用连通性徽标的类名 dem-check（同名规则曾覆盖状态颜色，卡片与详情里的文字 / 圆点全部变灰）
assert.equal((ci.CSS.match(/\.dem-check\{/g) || []).length, 1, 'exactly one base .dem-check rule (connectivity badge)')
assert.doesNotMatch(ci.CSS, /\.dem-check\{[^}]*cursor:pointer/, 'no checkbox-label rule overrides the badge styles')
assert.match(ci.CSS, /\.dem-check-ok,\.dem-check-dot-ok\{color:var\(--dem-ok-text\)\}/, 'badge text and card dot share the state colours')
const formWithSecrets = renderToString(h(EnvForm, { initial: ENV, settings: SETTINGS, types: TYPES, onSaved: noop, onCancel: noop }))
assert.match(formWithSecrets, /<label class="dem-check-option">/, 'password-clear checkboxes use dem-check-option')
assert.doesNotMatch(formWithSecrets, /<label class="dem-check">/, 'no checkbox label reuses dem-check')
const cardPlain = renderToString(h(EnvCard, { env: ENV, types: TYPES, onOpen: noop, onOpenInApp: noop, onOpenDetail: noop, onEdit: noop, onDeleted: noop }))
assert.equal(cardPlain.includes('测试'), false, 'without onCheck the card has no test button or badge')
const cardChecked = renderToString(h(EnvCard, { env: ENV, types: TYPES, onOpen: noop, onOpenInApp: noop, onOpenDetail: noop, onEdit: noop, onDeleted: noop, check: CHECK_FIXTURE('dev'), onCheck: noop }))
assert.match(text(cardChecked), /开发环境 v1\.1\.0 部分不可达/, 'badge sits in the card head next to the version')
assert.equal((cardChecked.match(/title="测试连通性（从本机发起，仅测网络可达）"/g) || []).length, 1, 'one 测试 button per card')
assert.equal((cardChecked.match(/dem-check-dot-ok"/g) || []).length, 2, 'ok dots on admin and host rows')
assert.equal((cardChecked.match(/dem-check-dot-fail"/g) || []).length, 1, 'fail dot on the business row')
assert.match(cardChecked, /title="连通性：连接超时"/)
const cardBusy = renderToString(h(EnvCard, { env: ENV, types: TYPES, onOpen: noop, onOpenInApp: noop, onOpenDetail: noop, onEdit: noop, onDeleted: noop, check: CHECK_FIXTURE('dev'), checking: true, onCheck: noop }))
assert.match(cardBusy, /disabled=""[^>]*>[^<]*<svg[^>]*>[\s\S]*?<\/svg>测试中…/)
const detailChecked = text(renderToString(h(EnvDetail, { env: ENV, types: TYPES, onBack: noop, onEdit: noop, onDeleted: noop, onOpen: noop, onOpenInApp: noop, check: CHECK_FIXTURE('dev'), onCheck: noop })))
assert.match(detailChecked, /连通性 HTTP 200 · 12 ms/)
assert.match(detailChecked, /连通性 连接超时/)
assert.match(detailChecked, /连通性 SSH 端口可连 · 3 ms/)
assert.equal((detailChecked.match(/连通性/g) || []).length, 4, 'one button + one line per tested component')
fetchCalls.length = 0
assert.deepEqual(await ci.checkEnv('dev'), CHECK_FIXTURE('dev'))
assert.equal(fetchCalls.at(-1).url, '/api/env-manager/envs/dev/check'); assert.equal(fetchCalls.at(-1).init.method, 'POST')
assert.deepEqual(await ci.checkAll(), [CHECK_FIXTURE('dev'), CHECK_FIXTURE('dns')])
assert.equal(fetchCalls.at(-1).url, '/api/env-manager/check'); assert.equal(fetchCalls.at(-1).init.method, 'POST')

console.log('ALL CLIENT SMOKE TESTS PASSED')

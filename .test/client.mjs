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
  { key: 'admin', label: '管理面', category: 'web', builtin: true, required: { url: true, webUsername: true, webPassword: true } },
  { key: 'business', label: '业务面', category: 'web', builtin: true, required: { url: true, webUsername: true, webPassword: true } },
  { key: 'tenant', label: '租户面', category: 'web', builtin: true, required: { url: true, webUsername: true, webPassword: true } },
  { key: 'server', label: '服务器', category: 'server', builtin: true, required: { host: true } },
]
const SETTINGS = { webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root', hasDefaultBackendPassword: true, hasDefaultServerPassword: false }
const AT = '2026-12-01T08:00:00.000Z'
const web = (key, type, typeLabel, url, w, b) => ({ key, type, typeLabel, category: 'web', url, web: w, backend: b })
const ENV = {
  id: 'dev', name: '开发环境', version: 'v1.1.0', note: 'n', tags: ['dev'], createdAt: AT, updatedAt: AT,
  versionHistory: [{ version: 'v1.0.0', note: '升级', at: AT }],
  components: [
    web('admin', 'admin', '管理面', 'https://admin.dev.example.com/',
      { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
      { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'config' }),
    web('business', 'business', '业务面', 'https://dev.example.com/',
      { username: 'devuser', usernameSource: 'custom', hasPassword: true, passwordSource: 'admin' },
      { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' }),
    web('tenant', 'tenant', '租户面', 'https://tenant.dev.example.com/',
      { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' },
      { username: 'sopuser', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }),
  ],
}
const SERVER = {
  id: 'dns', name: 'DNS 服务器', version: 'v1.0.0', tags: ['基础设施'], createdAt: AT, updatedAt: AT, versionHistory: [],
  components: [{ key: 'server', type: 'server', typeLabel: '服务器', category: 'server', host: '192.168.1.53', access: 'ssh', accessLabel: 'SSH', service: 'DNS / DHCP',
    account: { username: 'root', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' } }],
}
const RDP = { ...SERVER, id: 'jump', name: '跳板机', version: '', components: [{ key: 'server', type: 'server', typeLabel: '服务器', category: 'server', host: '10.0.0.1', port: 3390, access: 'rdp', accessLabel: '远程桌面', consoleUrl: 'https://jump.example.com/',
  account: { username: 'administrator', usernameSource: 'custom', hasPassword: false, passwordSource: 'none' } }] }
const MIXED = {
  id: 'prod', name: '生产环境', version: 'v2', tags: [], createdAt: AT, updatedAt: AT, versionHistory: [],
  components: [
    web('admin', 'admin', '管理面', undefined, { username: 'admin', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }, { username: 'sopuser', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }),
    { key: 'server', type: 'server', typeLabel: '服务器', category: 'server', host: '10.0.0.9', access: 'ssh', accessLabel: 'SSH', account: { username: 'root', usernameSource: 'default', hasPassword: false, passwordSource: 'none' } },
  ],
}
const ACCOUNTS = {
  admin: { web: { username: 'admin', password: 'adminpw', source: 'custom' }, backend: { username: 'sopuser', password: 'be-default', source: 'config' } },
  business: { web: { username: 'devuser', password: 'adminpw', source: 'admin' }, backend: { username: 'sopuser', password: 'be-default', source: 'config' } },
  tenant: { web: { username: 'admin', password: 'adminpw', source: 'admin' }, backend: { username: 'sopuser', password: null, source: 'none' } },
}
const SERVER_ACCOUNTS = { server: { server: { username: 'root', password: 'rootpw', source: 'custom' } } }
const fetchCalls = []
globalThis.fetch = async (url, init = {}) => {
  fetchCalls.push({ url, init })
  const ok = (result) => ({ ok: true, status: 200, json: async () => ({ ok: true, result }) })
  const method = init.method || 'GET'
  if (url.endsWith('/envs') && method === 'GET') return ok({ envs: [ENV, SERVER, RDP, MIXED], settings: SETTINGS, types: TYPES })
  if (url.endsWith('/secrets')) return ok({ accounts: url.includes('/dns/') ? SERVER_ACCOUNTS : ACCOUNTS })
  if (url.endsWith('/settings')) return ok({ settings: { ...SETTINGS, ...(method === 'POST' ? JSON.parse(init.body) : {}) } })
  if (url.endsWith('/envs') && method === 'POST') { const body = JSON.parse(init.body); return ok({ env: { ...ENV, ...body }, created: body.id !== 'dev', settings: SETTINGS, types: TYPES }) }
  if (/\/types\/[^/]+$/.test(url)) {
    const key = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1))
    const body = method === 'POST' ? JSON.parse(init.body) : null
    const next = TYPES.filter((t) => t.key !== key).concat(method === 'POST' ? [{ key, category: 'web', builtin: false, ...body }] : [])
    return ok({ types: next })
  }
  if (method === 'DELETE') return ok({ id: 'dev' })
  return { ok: false, status: 404, json: async () => ({ ok: false, error: 'not found' }) }
}

await import('../client.js')
assert.ok(loadArg, 'ModuleLoader.load called')
assert.equal(loadArg.id, '@local/dsh-env-manager')
const mod = loadArg.factory((name) => depsRequire(name))
assert.deepEqual(mod.inject, ['slots', 'layout'])
const { EnvPage, EnvDetail, EnvCard, EnvForm, EnvPanel, OpenButton, PanelIcon, ComponentRow, ComponentDetail, SettingsDialog, TypesDialog, Stats, buildInput, formFromEnv, componentItem, newItem, newForm, serverLoginCommand, requiredOf, jump, jumpInAppFromPage, openMainPage, openPanel, api, fetchEnvs, getAccounts, saveSettings, saveType, deleteType, formatTime, matches, CSS, DEFAULT_SETTINGS, DEFAULT_REQUIRED, TYPE_FIELDS, FIELD_LABELS, BUILTIN_TYPES } = mod.__internals
assert.deepEqual(BUILTIN_TYPES.map((t) => t.key), ['admin', 'business', 'tenant', 'server'])
assert.equal(DEFAULT_SETTINGS.serverUsername, 'root')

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
  layout: { selectPanel(id) { selectedPanels.push(id) }, panelInfo: { getSnapshot: () => ({ activePanelId: 'conversation' }), subscribe: () => () => {} } },
  slots: {
    inject(slot, cb) { const d = cb(); return typeof d === 'function' ? d : () => {} },
    register(opts, component) { registered.push({ ...opts, component }); return () => {} },
  },
  get(name) { return name === 'locale' ? { getLocale: () => 'en-US' } : undefined },
}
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
const nav = registered.find((r) => r.name === 'sidebar.panellist')
assert.equal(nav.id, 'env-manager')
assert.equal(nav.label(), '环境管理')
assert.equal(typeof nav.order, 'number')
assert.equal(nav.component, PanelIcon)
const pane = registered.find((r) => r.name === 'sidebar.right.pane.tab')
assert.equal(pane.key, '@local/dsh-env-manager')
const header = registered.find((r) => r.name === 'conversation.session.header.actions')
assert.equal(header.id, 'env-manager-open')

// ---- icons / header button
const iconHtml = renderToString(h(PanelIcon, { size: 18 }))
assert.match(iconHtml, /<svg[^>]*width="18"/)
assert.match(iconHtml, /<rect/)
assert.doesNotMatch(iconHtml, /#[0-9a-f]{3,6}/i, 'panel icon is monochrome (currentColor)')
const headerBtn = renderToString(h(OpenButton, { ctx }))
assert.match(headerBtn, /环境/)
assert.match(headerBtn, /dem-header-btn/)
selectedPanels.length = 0
const openClick = /onClick:"([^"]*)"/.exec(headerBtn)
// simulate click via component props
let clicked = false
renderToString(h(OpenButton, { ctx: { layout: { selectPanel(id) { clicked = id; } } } }))
assert.ok(headerBtn.includes('环境'))

// ---- page
const page = renderToString(h(EnvPage, { ctx }))
assert.match(page, /环境管理/)
assert.match(page, /正在加载/)
assert.match(page, /dem-page-inner/)
assert.match(page, /新建环境/)
assert.match(page, /默认账号/)
assert.equal(fetchCalls.length, 0, 'SSR must not fetch')

// ---- card (web components)
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const card = renderToString(h(EnvCard, { env: ENV, types: TYPES, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
assert.equal((card.match(/class="dem-comp-row"/g) || []).length, 3)
const cardText = text(card)
assert.match(cardText, /Web devuser/)
assert.match(cardText, /后端 sopuser/)
assert.match(cardText, /Web admin/)
assert.equal((card.match(/dem-mask/g) || []).length, 5, '5 saved passwords → 5 masks (tenant backend has none)')
assert.match(card, /同管理面/)
assert.match(card, /dem-src" title="密码来源：默认">默认</); assert.match(card, /dem-src" title="密码来源：同管理面">同管理面</)
assert.equal((card.match(/<a /g) || []).length, 3, 'three urls')
assert.equal((card.match(/<button/g) || []).length, 3 * 3 + 3, 'per url: inapp/external/copy, plus detail/edit/delete')
assert.doesNotMatch(card, /adminpw/)
assert.doesNotMatch(card, /未配置地址/)
assert.match(cardText, /更新于 /)
assert.match(cardText, /1 个历史版本/)
// server card
const scard = renderToString(h(EnvCard, { env: SERVER, types: TYPES, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
const scardText = text(scard)
assert.equal((scard.match(/class="dem-comp-row"/g) || []).length, 1)
assert.match(scard, /192\.168\.1\.53/)
assert.match(scard, /DNS \/ DHCP/)
assert.match(scardText, /登录方式 SSH/)
assert.match(scardText, /系统账号 root/)
assert.match(scard, /复制登录命令：ssh root@192\.168\.1\.53/)
assert.match(scard, /复制主机地址/)
assert.doesNotMatch(scard, /未配置地址|Web 登录|后端/)
assert.equal((scard.match(/<button/g) || []).length, 2 + 3)
const rcard = renderToString(h(EnvCard, { env: RDP, types: TYPES, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
assert.match(rcard, /10\.0\.0\.1:3390/)
assert.match(rcard, /控制台/)
assert.match(rcard, /jump\.example\.com/)
assert.match(rcard, /复制登录命令：mstsc \/v:10\.0\.0\.1:3390/)
assert.match(rcard, /在应用内打开控制台/)
assert.match(rcard, /无密码/)
const mcard = renderToString(h(EnvCard, { env: MIXED, types: TYPES, onOpen() {}, onOpenInApp() {}, onOpenDetail() {}, onEdit() {}, onDeleted() {} }))
assert.match(mcard, /未配置地址/)
assert.match(mcard, /10\.0\.0\.9/)
assert.equal((mcard.match(/class="dem-comp-row"/g) || []).length, 2)

// ---- detail
const detail = renderToString(h(EnvDetail, { env: ENV, types: TYPES, onBack() {}, onEdit() {}, onDeleted() {}, onOpen() {}, onOpenInApp() {} }))
assert.match(detail, /环境内容/)
assert.equal((detail.match(/class="dem-comp"/g) || []).length, 3)
assert.equal((detail.match(/Web 登录/g) || []).length, 3)
assert.equal((detail.match(/后端账号/g) || []).length, 3)
assert.equal((detail.match(/dem-secret-value dem-masked/g) || []).length, 5)
assert.doesNotMatch(detail, /adminpw|be-default/)
assert.match(detail, /dem-comp-key">admin/)
assert.match(detail, /dem-comp-key">tenant/)
assert.equal((detail.match(/<\/svg>打开<\/button>/g) || []).length, 3, 'one primary 打开 button per component')
assert.match(detail, /返回环境列表/)
assert.match(detail, /版本历史/)
assert.match(detail, /备注/)
const sdetail = renderToString(h(EnvDetail, { env: SERVER, types: TYPES, onBack() {}, onEdit() {}, onDeleted() {}, onOpen() {}, onOpenInApp() {} }))
assert.match(sdetail, /主机/)
assert.match(sdetail, /登录命令/)
assert.match(sdetail, /<code>ssh root@192\.168\.1\.53<\/code>/)
assert.match(sdetail, /dem-cmd/)
assert.match(sdetail, /系统账号/)
assert.match(sdetail, /••••••••/)
assert.doesNotMatch(sdetail, /Web 控制台|Web 登录/)
const rdetail = renderToString(h(EnvDetail, { env: RDP, types: TYPES, onBack() {}, onEdit() {}, onDeleted() {}, onOpen() {}, onOpenInApp() {} }))
assert.match(rdetail, /Web 控制台/)
assert.match(rdetail, /打开控制台/)
assert.match(rdetail, /<code>mstsc \/v:10\.0\.0\.1:3390<\/code>/)
assert.match(rdetail, /未设置/)
const emptyDetail = renderToString(h(EnvDetail, { env: { ...SERVER, components: [] }, types: TYPES, onBack() {}, onEdit() {}, onDeleted() {}, onOpen() {}, onOpenInApp() {} }))
assert.match(emptyDetail, /尚无内容/)

// ---- form
const noop = async () => {}
const newFormHtml = renderToString(h(EnvForm, { settings: SETTINGS, types: TYPES, onSaved: noop, onCancel() {} }))
assert.match(newFormHtml, /新建环境/)
assert.match(newFormHtml, /环境内容/)
assert.equal((newFormHtml.match(/class="dem-comp-editor"/g) || []).length, 1, 'new env starts with exactly one component')
assert.match(newFormHtml, /dem-add/)
assert.match(newFormHtml, /添加内容/)
assert.doesNotMatch(newFormHtml, /可任意组合|没有必填项/, 'redundant hint removed from the section header')
const labels = (html) => [...html.matchAll(/dem-field-label">([^<]*)/g)].map((m) => m[1]).filter((s) => s !== '*')
assert.deepEqual(labels(newFormHtml), ['环境标识', '环境名称', '当前版本', '标签', '备注', '主机地址', '端口', '登录方式', 'Web 控制台地址', '服务说明', '系统账号', '密码'])
assert.equal((newFormHtml.match(/<option/g) || []).length, 4 + 4 + 4, 'type select + access select + add-type select')
assert.equal((newFormHtml.match(/required=""/g) || []).length, 3, 'id, name, host')
assert.doesNotMatch(newFormHtml, /管理面地址|业务面地址/)
assert.match(newFormHtml, /value="server" selected=""/)
assert.match(newFormHtml, /placeholder="192.168.1.53 \/ dns.internal.example.com"/)
assert.doesNotMatch(newFormHtml, /placeholder="admin"|placeholder="sopuser"/, 'new env starts with a server component: no web account fields yet')
assert.match(newFormHtml, /placeholder="root"/)
const editHtml = renderToString(h(EnvForm, { initial: ENV, settings: SETTINGS, types: TYPES, onSaved: noop, onCancel() {} }))
assert.match(editHtml, /编辑环境/)
assert.match(editHtml, /disabled=""/)
assert.equal((editHtml.match(/class="dem-comp-editor"/g) || []).length, 3)
assert.match(editHtml, /清除自设密码，恢复为同管理面/)
assert.doesNotMatch(editHtml, /清除自设密码，恢复默认/)
assert.match(editHtml, /value="devuser"/)
assert.doesNotMatch(editHtml, /<input[^>]*value="admin"/, 'default usernames are not written into the inputs (placeholder instead)')
assert.doesNotMatch(editHtml, /adminpw/)
assert.match(editHtml, /value="https:\/\/dev.example.com\/"/)
assert.match(editHtml, /留空保持不变/)
assert.doesNotMatch(editHtml, /留空则同管理面"/, 'edit mode never shows create-mode placeholder') // create placeholder contains 留空则同管理面 without quote suffix
// required markers come from the type configuration: web types need url + Web password (business/tenant inherit from the admin item)
assert.equal((editHtml.match(/required=""/g) || []).length, 1 + 3 + 1, 'name (id is disabled on edit), 3 urls, admin Web password (business/tenant inherit)')
assert.deepEqual(requiredOf(TYPES, 'admin'), { url: true, webUsername: true, webPassword: true })
assert.deepEqual(requiredOf(TYPES, 'server'), { host: true })
assert.deepEqual(requiredOf([{ key: 'x', label: 'X', category: 'server' }], 'x'), DEFAULT_REQUIRED.server, 'falls back to category defaults when a type has no required config')
const editorsOf = (html) => html.split('class="dem-comp-editor"').slice(1)
assert.equal((editorsOf(editHtml)[2].match(/required=""/g) || []).length, 1, 'tenant editor: url required (web password inherited from admin)')
// a new env whose only component is a web type must provide its own Web password (nothing to inherit from)
const tenantOnlyEnv = { ...ENV, components: [{ ...ENV.components[2], web: { username: 'admin', usernameSource: 'default', hasPassword: false, passwordSource: 'none' } }] }
const newWebForm = renderToString(h(EnvForm, { initial: tenantOnlyEnv, settings: SETTINGS, types: TYPES, onSaved: noop, onCancel() {} }))
const tenantOnly = editorsOf(newWebForm)[0] || ''
assert.doesNotMatch(tenantOnly, /留空则同管理面/, 'no inheritance hint when there is no admin component to inherit from')
assert.equal((tenantOnly.match(/required=""/g) || []).length, 2, 'tenant-only env: url + Web password required')
// relaxing a type in 类型管理 removes the markers
const relaxedTypes = TYPES.map((t) => (t.key === 'tenant' ? { ...t, required: {} } : t))
const relaxedHtml = renderToString(h(EnvForm, { initial: ENV, settings: SETTINGS, types: relaxedTypes, onSaved: noop, onCancel() {} }))
assert.equal((editorsOf(relaxedHtml)[2].match(/required=""/g) || []).length, 0, 'tenant editor has no required field once the type no longer requires any')
const serverEdit = renderToString(h(EnvForm, { initial: RDP, settings: SETTINGS, types: TYPES, onSaved: noop, onCancel() {} }))
assert.deepEqual(labels(serverEdit), ['环境标识', '环境名称', '当前版本', '版本变更说明', '标签', '备注', '主机地址', '端口', '登录方式', 'Web 控制台地址', '服务说明', '系统账号', '密码'])
assert.match(serverEdit, /value="10.0.0.1"/)
assert.match(serverEdit, /value="3390"/)
assert.match(serverEdit, /value="administrator"/)
assert.match(serverEdit, /value="rdp" selected=""/)
const customSettings = renderToString(h(EnvForm, { initial: ENV, settings: { ...SETTINGS, webUsername: 'ops', backendUsername: 'svc', serverUsername: 'adminuser' }, types: TYPES, onSaved: noop, onCancel() {} }))
assert.match(customSettings, /placeholder="ops"/)
assert.match(customSettings, /placeholder="svc"/)
assert.doesNotMatch(customSettings, /placeholder="admin"|placeholder="sopuser"/)
// extended types are rendered from the type list
const extTypes = TYPES.concat([{ key: 'bastion', label: '堡垒机', category: 'server', builtin: false }])
assert.match(renderToString(h(EnvForm, { settings: SETTINGS, types: extTypes, onSaved: noop, onCancel() {} })), /<option value="bastion">堡垒机<\/option>/)

// ---- buildInput
const form = newForm()
Object.assign(form, { id: 'DNS2', name: '备份服务器', version: '', tags: '基础设施, 机房A' })
Object.assign(form.components[0], { host: 'backup.internal:2222', service: '备份 / rsync', serverPassword: 'Bk-pw-1', consoleUrl: '', port: '' })
const created = buildInput(form, TYPES, true)
assert.equal(created.id, 'dns2')
assert.equal(created.name, '备份服务器')
assert.deepEqual(created.tags, ['基础设施', '机房A'])
assert.equal(created.components.length, 1)
assert.deepEqual(created.components[0], { type: 'server', host: 'backup.internal:2222', access: 'ssh', service: '备份 / rsync', serverPassword: 'Bk-pw-1' })
assert.equal(created.changeNote, undefined)
assert.equal(created.note, undefined)
const editForm = formFromEnv(ENV, TYPES)
editForm.changeNote = ''
const edited = buildInput(editForm, TYPES, false)
assert.deepEqual(edited.components.map((c) => c.key), ['admin', 'business', 'tenant'])
assert.deepEqual(edited.components[0], { key: 'admin', type: 'admin', name: '', url: 'https://admin.dev.example.com/', webUsername: '', backendUsername: '' })
assert.deepEqual(edited.components[1], { key: 'business', type: 'business', name: '', url: 'https://dev.example.com/', webUsername: 'devuser', backendUsername: '' })
assert.equal(edited.changeNote, '')
editForm.components[0].clearWeb = true
editForm.components[1].webPassword = 'newpw'
const edited2 = buildInput(editForm, TYPES, false)
assert.equal(edited2.components[0].webPassword, '')
assert.equal(edited2.components[1].webPassword, 'newpw')
assert.equal('webPassword' in edited2.components[2], false)
const rdpForm = formFromEnv(RDP, TYPES)
assert.deepEqual(buildInput(rdpForm, TYPES, false).components[0], { key: 'server', type: 'server', name: '', host: '10.0.0.1', port: 3390, access: 'rdp', consoleUrl: 'https://jump.example.com/', service: '', serverUsername: 'administrator' })
rdpForm.components[0].port = ''
assert.equal(buildInput(rdpForm, TYPES, false).components[0].port, '', 'clearing port on edit sends empty string')
const dnsForm = formFromEnv(SERVER, TYPES)
assert.equal(dnsForm.components[0].hasServer, true)
assert.equal(dnsForm.components[0].serverUsername, '', 'default username is not pre-filled')
dnsForm.components[0].clearServer = true
assert.equal(buildInput(dnsForm, TYPES, false).components[0].serverPassword, '')
assert.equal(componentItem(ENV.components[1], TYPES).hasWeb, false)
assert.equal(componentItem(ENV.components[1], TYPES).hasBackend, false)
assert.equal(componentItem(ENV.components[0], TYPES).hasWeb, true)
assert.equal(componentItem({ key: 'x', type: 'business', url: 'https://a.b', web: { username: 'u', usernameSource: 'custom' } }, TYPES).webUsername, 'u')
const item = newItem('admin')
assert.match(item.key, /^new-\d+$/)
assert.equal(item.type, 'admin')

// ---- serverLoginCommand (component-level)
assert.equal(serverLoginCommand(SERVER.components[0]), 'ssh root@192.168.1.53')
assert.equal(serverLoginCommand({ host: 'h', port: 2222, access: 'ssh', account: { username: 'ops' } }), 'ssh ops@h -p 2222')
assert.equal(serverLoginCommand({ host: 'h', port: 22, access: 'ssh' }), 'ssh root@h')
assert.equal(serverLoginCommand(RDP.components[0]), 'mstsc /v:10.0.0.1:3390')
assert.equal(serverLoginCommand({ host: 'h', port: 3389, access: 'rdp' }), 'mstsc /v:h')
assert.equal(serverLoginCommand({ host: 'h', access: 'web', consoleUrl: 'https://c.example.com' }), 'https://c.example.com')
assert.equal(serverLoginCommand({ host: 'h', access: 'other' }), '')
assert.equal(serverLoginCommand({ host: '[fe80::1]', port: 2222, access: 'ssh', account: { username: 'ops' } }), 'ssh ops@fe80::1 -p 2222')
assert.equal(serverLoginCommand({}), '')

// ---- search / stats
assert.ok(matches(ENV, 'devuser'))
assert.ok(matches(ENV, '租户面'))
assert.ok(matches(ENV, 'ADMIN.DEV'))
assert.ok(!matches(ENV, 'adminpw'))
assert.ok(matches(SERVER, '192.168.1.53'))
assert.ok(matches(SERVER, 'dns dhcp'))
assert.ok(matches(SERVER, '服务器'))
assert.ok(!matches(ENV, '192.168'))
const stats = renderToString(h(Stats, { envs: [ENV, SERVER, RDP, MIXED], types: TYPES }))
for (const label of ['环境总数', '含管理面', '含业务面', '含租户面', '含服务器']) assert.ok(stats.includes(label), label)
assert.match(stats, /dem-stat-num">4<\/div><div class="dem-stat-label">环境总数/)
assert.match(stats, /dem-stat-num">2<\/div><div class="dem-stat-label">含管理面/)
assert.match(stats, /dem-stat-num">3<\/div><div class="dem-stat-label">含服务器/)

// ---- settings dialog
const dlg = renderToString(h(SettingsDialog, { settings: SETTINGS, onClose() {}, onSaved: noop }))
assert.match(dlg, /role="dialog"/)
assert.match(dlg, /管理面 \/ 业务面 \/ 租户面/)
assert.match(dlg, /默认 Web 账号/)
assert.match(dlg, /默认后端账号/)
assert.match(dlg, /默认后端密码/)
assert.match(dlg, /服务器/)
assert.match(dlg, /默认服务器账号/)
assert.match(dlg, /默认服务器密码/)
assert.match(dlg, /placeholder="root"/)
assert.match(dlg, /留空恢复 root/)
assert.match(dlg, /清除默认后端密码/)
assert.doesNotMatch(dlg, /清除默认服务器密码/, 'no clear checkbox when no default server password')
assert.match(renderToString(h(SettingsDialog, { settings: { ...SETTINGS, hasDefaultServerPassword: true }, onClose() {}, onSaved: noop })), /清除默认服务器密码/)

// ---- 类型管理 dialog
const tdlg = renderToString(h(TypesDialog, { types: TYPES, onClose() {}, onSaved: noop }))
assert.match(tdlg, /role="dialog"/)
assert.match(tdlg, /aria-label="类型管理"/)
assert.match(tdlg, /环境内容类型/)
assert.equal((tdlg.match(/class="dem-type-row"/g) || []).length, 4)
assert.equal((tdlg.match(/>内置<\/span>/g) || []).length, 4)
assert.doesNotMatch(tdlg, /删除此类型|确认删除/, 'builtin types cannot be deleted')
assert.match(tdlg, /新增类型/)
assert.match(tdlg, /必填：<!-- -->地址、Web 账号、Web 密码/)
assert.match(tdlg, /必填：<!-- -->主机地址<\/div>/)
const custom = TYPES.concat([{ key: 'bastion', label: '堡垒机', category: 'server', builtin: false, required: { host: true, port: true } }])
const tdlgCustom = renderToString(h(TypesDialog, { types: custom, onClose() {}, onSaved: noop }))
assert.equal((tdlgCustom.match(/class="dem-type-row"/g) || []).length, 5)
assert.equal((tdlgCustom.match(/删除此类型/g) || []).length, 2, 'title + aria-label on the single custom type')
assert.match(tdlgCustom, /必填：<!-- -->主机地址、端口/)
assert.equal((tdlgCustom.match(/>内置<\/span>/g) || []).length, 4)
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
assert.equal(selectedPanels.at(-1), 'conversation')
assert.equal(jumpInAppFromPage(ctx, 'https://y.example.com'), true)
assert.equal(selectedPanels.at(-1), 'conversation')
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
assert.deepEqual(list.types.map((t) => t.key), ['admin', 'business', 'tenant', 'server'])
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
assert.equal(typeAfterSave.at(-1).key, 'bastion')
assert.equal(fetchCalls.at(-1).init.method, 'POST')
assert.deepEqual(JSON.parse(fetchCalls.at(-1).init.body), { label: '堡垒机', category: 'server', required: { host: true, port: true } })
const typeAfterDelete = await deleteType('bastion')
assert.equal(typeAfterDelete.some((t) => t.key === 'bastion'), false)
assert.equal(fetchCalls.at(-1).init.method, 'DELETE')

// ---- time
const now = new Date()
const pad = (n) => String(n).padStart(2, '0')
assert.equal(formatTime(new Date(now.getFullYear(), 11, 1, 9, 5).toISOString()), '12-01 09:05')
assert.equal(formatTime(''), '—')

console.log('ALL CLIENT SMOKE TESTS PASSED')

// Client smoke test (v2 account model): load client.js under a fake window/document, apply() with a mock ctx,
// server-render the components, and verify every DSH theme token used in CSS really exists
// in the installed design-platform.css (light + dark) or carries a fallback.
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

// ---- fixtures: Host viewOf() / accountsOf() shapes
const SETTINGS = { webUsername: 'admin', backendUsername: 'sopuser', hasDefaultBackendPassword: true }
const ENV = {
  id: 'dev', name: '开发环境', version: 'v1.1.0',
  planes: {
    business: { url: 'https://dev.example.com/', label: '业务面',
      web: { username: 'devuser', usernameSource: 'custom', hasPassword: true, passwordSource: 'admin' },
      backend: { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' } },
    admin: { url: 'https://admin.dev.example.com/', label: '管理面',
      web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
      backend: { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'config' } },
  },
  note: 'n', tags: ['dev'], versionHistory: [{ version: 'v1.0.0', note: '升级', at: '2026-12-01T07:00:00.000Z' }],
  createdAt: '2026-12-01T07:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z', missingAdminPassword: false,
}
const TENANT = { url: 'https://tenant.dev.example.com/', label: '租户面',
  web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' },
  backend: { username: 'sopuser', usernameSource: 'default', hasPassword: false, passwordSource: 'none' } }
const withTenant = { ...ENV, planes: { ...ENV.planes, tenant: TENANT } }
const ACCOUNTS = {
  web: { business: { username: 'devuser', password: 'adminpw', source: 'admin' }, admin: { username: 'admin', password: 'adminpw', source: 'custom' }, tenant: { username: 'admin', password: 'adminpw', source: 'admin' } },
  backend: { business: { username: 'sopuser', password: 'be-default', source: 'config' }, admin: { username: 'sopuser', password: 'be-default', source: 'config' } },
}
const fetchCalls = []
globalThis.fetch = async (url, init = {}) => {
  fetchCalls.push({ url, init })
  const ok = (result) => ({ ok: true, status: 200, json: async () => ({ ok: true, ...result }) })
  const method = init.method || 'GET'
  if (url.endsWith('/envs') && method === 'GET') return ok({ envs: [ENV], settings: SETTINGS })
  if (url.endsWith('/secrets')) return ok({ accounts: ACCOUNTS })
  if (url.endsWith('/settings')) return ok({ settings: { ...SETTINGS, ...(method === 'POST' ? JSON.parse(init.body) : {}) } })
  if (url.endsWith('/envs') && method === 'POST') { const body = JSON.parse(init.body); return ok({ env: { ...ENV, ...body }, created: body.id !== 'dev' }) }
  if (method === 'DELETE') return ok({ id: 'dev' })
  return { ok: false, status: 404, json: async () => ({ ok: false, error: 'not found' }) }
}

await import('../client.js')
assert.ok(loadArg, 'ModuleLoader.load called')
assert.equal(loadArg.id, '@local/dsh-env-manager')
const mod = loadArg.factory((name) => depsRequire(name))
assert.deepEqual(mod.inject, ['slots', 'layout'])
const { EnvPage, EnvDetail, EnvCard, EnvForm, EnvPanel, OpenButton, PanelIcon, SettingsDialog, Stats, buildInput, formFromEnv, jump, jumpInAppFromPage, openMainPage, openPanel, api, fetchEnvs, getAccounts, saveSettings, formatTime, matches, CSS, DEFAULT_SETTINGS } = mod.__internals

// ---- theme: every --dsw-* token referenced must exist in the real DSH theme CSS (or have a fallback)
// design-platform.css is extracted from the DSH installation (see .test/deps/README.md) and is not committed;
// when it is absent only the structural checks below run.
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
assert.match(CSS, /\.dem-dialog-backdrop\{/, 'settings dialog styles present')
console.log('✓ theme tokens: ' + used.length + ' references' + (themeCss ? ', all defined in DSH light/dark CSS or fallback' : ' (design-platform.css not present, definition check skipped)'))

let activePanelId = 'conversation'
const ctx = {
  effect(fn, label) { const d = fn(); assert.equal(typeof d, 'function', `effect ${label} must return a disposer`); return d },
  inject(deps, cb) { assert.deepEqual(deps, ['sidebarRight', 'sidebarRightTabs']); cb(ctx) },
  layout: {
    selectPanel(id) { selectedPanels.push(id); activePanelId = id },
    panelInfo: { getSnapshot: () => ({ activePanelId }), subscribe: () => () => {} },
  },
  sidebarRightTabs: { register(def) { tabDef = def; return () => {} } },
  sidebarRight: {
    openTab(kind, opts) { opened.push({ kind, opts }) },
    openTabIn(sessionId, kind, opts) { opened.push({ sessionId, kind, opts }) },
  },
  slots: {
    inject(name, cb) { cb() },
    register(opts, Component) { registered.push({ ...opts, Component }); return () => {} },
  },
}
mod.apply(ctx)

assert.equal(tabDef.kind, 'env-manager'); assert.equal(tabDef.priority, 'extension'); assert.equal(tabDef.guide.length, 1); assert.equal(tabDef.title(), '环境管理')
assert.equal(styleNodes.length, 1); assert.equal(styleNodes[0].attrs['data-dsh-env-manager'], 'style'); assert.match(styleNodes[0].textContent, /\.dem-page\{/)
const bySlot = (name) => registered.filter((r) => r.name === name)
assert.equal(bySlot('main').length, 1); assert.equal(bySlot('main')[0].key, 'env-manager')
assert.equal(bySlot('sidebar.panellist').length, 1)
const entry = bySlot('sidebar.panellist')[0]
assert.equal(entry.id, 'env-manager'); assert.equal(typeof entry.label, 'function'); assert.equal(entry.label(), '环境管理'); assert.equal(typeof entry.order, 'number')
assert.equal(bySlot('sidebar.right.pane.tab').length, 1)
assert.equal(bySlot('sidebar.right.pane.tab')[0].key, '@local/dsh-env-manager')
assert.equal(bySlot('conversation.session.header.actions').length, 1)
assert.equal(bySlot('conversation.session.header.actions')[0].id, 'env-manager-open')
console.log('✓ apply(): tab def, style, main + panellist + right sidebar + header registrations')

const iconHtml = renderToString(h(entry.Component, { size: 18 }))
assert.match(iconHtml, /<svg[^>]*width="18"/); assert.match(iconHtml, /<rect/); assert.doesNotMatch(iconHtml, /#[0-9a-f]{3,6}/i, 'icon uses currentColor')
console.log('✓ PanelIcon render')

const header = bySlot('conversation.session.header.actions')[0]
const headerHtml = renderToString(h(header.Component, header.inject('session-1')))
assert.match(headerHtml, /环境/)
header.Component({ ctx, sessionId: 'session-1' }).props.onClick()
assert.deepEqual(selectedPanels, ['env-manager'])
console.log('✓ header button opens main page')

const main = bySlot('main')[0]
const mainProps = main.inject()
assert.equal(mainProps.ctx, ctx)
const pageHtml = renderToString(h(main.Component, mainProps))
assert.match(pageHtml, /环境管理/); assert.match(pageHtml, /正在加载/); assert.match(pageHtml, /dem-page-inner/); assert.match(pageHtml, /新建环境/); assert.match(pageHtml, /默认账号/)
assert.equal(fetchCalls.length, 0, 'SSR must not fetch')
console.log('✓ EnvPage initial render')

const text = (html) => html.replace(/<!-- -->/g, '')
const count = (html, re) => (html.match(re) || []).length
const noop = () => {}
const cardProps = { onOpen: noop, onOpenInApp: noop, onOpenDetail: noop, onEdit: noop, onDeleted: noop }

// ---- 卡片：每个面两行账号摘要（Web / 后端），继承来源带徽章，租户面未配置时不显示
const cardHtml = renderToString(h(EnvCard, { env: ENV, ...cardProps }))
const cardText = text(cardHtml)
assert.match(cardHtml, /dem-envcard/)
assert.match(cardHtml, /dev\.example\.com/); assert.match(cardHtml, /admin\.dev\.example\.com/)
assert.doesNotMatch(cardHtml, /未配置/, 'both required planes configured')
assert.doesNotMatch(cardHtml, /租户面/, 'tenant hidden when not configured')
assert.equal(count(cardHtml, /class="dem-accts"/g), 2, 'one account summary line per plane')
assert.match(cardText, /Web <b>devuser<\/b>/, 'custom web username shown'); assert.match(cardText, /后端 <b>sopuser<\/b>/, 'backend username shown')
assert.match(cardText, /Web <b>admin<\/b>/)
assert.equal(count(cardHtml, /class="dem-mask"/g), 4, 'four masked passwords')
assert.match(cardText, /同管理面/); assert.match(cardText, /默认/, 'inheritance / default badges')
assert.doesNotMatch(cardHtml, /adminpw|be-default/, 'no secrets on card')
assert.match(cardHtml, /详情/); assert.match(cardHtml, /编辑/)
assert.equal(count(cardHtml, /<button/g), 2 * 3 + 3, '2 planes × 3 buttons + 详情/编辑/删除')
assert.doesNotMatch(cardHtml, /确认删除/, 'confirm hidden by default')
assert.doesNotMatch(cardHtml, /缺密码/)
const tenantHtml = renderToString(h(EnvCard, { env: withTenant, ...cardProps }))
assert.match(tenantHtml, /租户面/); assert.match(tenantHtml, /tenant\.dev\.example\.com/); assert.doesNotMatch(tenantHtml, /未配置/)
assert.equal(count(tenantHtml, /class="dem-accts"/g), 3)
assert.match(text(tenantHtml), /后端 <b>sopuser<\/b><!-- --> ?<span class="dem-muted">无密码|无密码/)
assert.equal(count(tenantHtml, /<button/g), 3 * 3 + 3, '3 planes × 3 buttons + 详情/编辑/删除')
// 旧数据：缺少管理面 → 保留「未配置」行；缺少管理面密码 → 警示徽章
const legacy = { ...ENV, planes: { business: ENV.planes.business }, missingAdminPassword: true }
const legacyHtml = renderToString(h(EnvCard, { env: legacy, ...cardProps }))
assert.equal(count(legacyHtml, /未配置/), 1, 'admin plane missing keeps one 未配置 row')
assert.match(legacyHtml, /管理面/); assert.doesNotMatch(legacyHtml, /租户面/); assert.match(legacyHtml, /缺密码/)
const compactHtml = renderToString(h(EnvCard, { env: ENV, compact: true, ...cardProps }))
assert.match(compactHtml, /dem-envcard-compact/)
console.log('✓ EnvCard render (per-plane Web / 后端 summaries, badges, legacy)')

// ---- 详情：每个面 = 地址操作 + Web 登录 / 后端账号两块
const detailHtml = renderToString(h(EnvDetail, { env: ENV, onBack: noop, onEdit: noop, onDeleted: noop, onOpen: noop, onOpenInApp: noop }))
const detailText = text(detailHtml)
assert.match(detailHtml, /访问地址与账号/); assert.match(detailHtml, /版本历史/); assert.match(detailHtml, /备注/)
assert.match(detailHtml, /应用内打开/); assert.match(detailHtml, /打开/)
assert.match(detailHtml, /v1\.0\.0/); assert.match(detailHtml, /升级/); assert.match(detailHtml, /当前版本/)
assert.equal(count(detailHtml, /class="dem-plane"/g), 2, 'one plane block per visible plane')
assert.equal(count(detailHtml, /Web 登录/g), 2); assert.equal(count(detailHtml, /后端账号/g), 2)
assert.match(detailText, /账号使用默认值/, 'admin plane uses default usernames')
assert.equal(count(detailText, /账号使用默认值/g), 1, 'business plane has a custom web username')
assert.equal(count(detailHtml, /class="dem-secret-value dem-masked"/g), 4, 'four masked passwords')
assert.doesNotMatch(detailHtml, /未设置/, 'all four passwords set')
assert.doesNotMatch(detailHtml, /adminpw|be-default/, 'no secrets in detail')
assert.match(detailHtml, /devuser/); assert.match(detailHtml, /sopuser/); assert.match(detailHtml, /admin\.dev\.example\.com/)
assert.match(detailHtml, /返回环境列表/)
assert.doesNotMatch(detailHtml, /租户面/); assert.doesNotMatch(detailHtml, /缺少管理面 Web 密码/)
const tenantDetail = renderToString(h(EnvDetail, { env: withTenant, onBack: noop, onEdit: noop, onDeleted: noop, onOpen: noop, onOpenInApp: noop }))
assert.match(tenantDetail, /租户面/); assert.equal(count(tenantDetail, /class="dem-plane"/g), 3)
assert.equal(count(tenantDetail, /未设置/g), 1, 'tenant backend password missing → 未设置')
const legacyDetail = renderToString(h(EnvDetail, { env: legacy, onBack: noop, onEdit: noop, onDeleted: noop, onOpen: noop, onOpenInApp: noop }))
assert.match(legacyDetail, /缺少管理面 Web 密码/, 'legacy env warns about missing admin password')
assert.match(legacyDetail, /请点击「编辑」补填管理面地址/, 'legacy env without admin plane renders an unconfigured row instead of crashing')
console.log('✓ EnvDetail render (per-plane account blocks)')

const panel = bySlot('sidebar.right.pane.tab')[0]
const panelHtml = renderToString(h(panel.Component, panel.inject()))
assert.match(panelHtml, /环境管理/); assert.match(panelHtml, /dem-skeleton/); assert.match(panelHtml, /完整页面/); assert.equal(panelHtml.includes('加载中'), false)
console.log('✓ EnvPanel initial render')

// ---- 表单：管理面 / 业务面必填地址，管理面 Web 密码必填，其他密码留空继承；租户面填写地址后才出现账号字段
const newForm = renderToString(h(EnvForm, { settings: SETTINGS, onSaved: noop, onCancel: noop }))
const newText = text(newForm)
assert.match(newForm, /新建环境/); assert.match(newForm, /创建环境/); assert.doesNotMatch(newForm, /清除/)
assert.match(newText, /管理面/); assert.match(newText, /业务面/); assert.match(newText, /租户面/); assert.match(newText, /Web 密码必填/); assert.match(newText, /可选/)
assert.equal(count(newForm, /Web 账号/g), 2, 'tenant account fields hidden without tenant url')
assert.match(newForm, /placeholder="必填"/, 'admin web password placeholder')
assert.match(newForm, /placeholder="留空则同管理面"/, 'business web password placeholder')
assert.equal(count(newForm, /placeholder="留空则同管理面 Web 密码"/g), 2, 'backend password placeholders')
assert.equal(count(newForm, /placeholder="admin"/g), 2); assert.equal(count(newForm, /placeholder="sopuser"/g), 2)
assert.match(newForm, /required=""/); assert.equal(count(newForm, /required=""/g), 5, 'id, name, admin url, business url, admin web password')
assert.match(newForm, /后台管理系统的登录地址/); assert.match(newForm, /用户端 \/ 门户的登录地址/)
const editForm = renderToString(h(EnvForm, { initial: ENV, settings: SETTINGS, onSaved: noop, onCancel: noop }))
const editText = text(editForm)
assert.match(editForm, /编辑环境/); assert.match(editForm, /disabled=""/, 'id disabled on edit')
assert.match(editText, /清除自设密码，恢复为同管理面/); assert.match(editText, /清除自设密码，恢复默认/); assert.match(editText, /留空保持不变/)
assert.match(editText, /已设置，留空保持不变/, 'admin web password hint when set')
assert.doesNotMatch(editForm, /adminpw|be-default/, 'never prefill secrets')
assert.match(editForm, /value="https:\/\/dev\.example\.com\/"/); assert.match(editForm, /value="devuser"/, 'custom username prefilled')
assert.equal(count(editForm, /value="admin"/g), 0, 'default usernames are not prefilled (empty = default)')
assert.equal(count(editForm, /Web 账号/g), 2)
const legacyForm = renderToString(h(EnvForm, { initial: legacy, settings: SETTINGS, onSaved: noop, onCancel: noop }))
assert.match(text(legacyForm), /尚未设置，必填/)
const tenantForm = renderToString(h(EnvForm, { initial: withTenant, settings: SETTINGS, onSaved: noop, onCancel: noop }))
assert.equal(count(tenantForm, /Web 账号/g), 3, 'tenant account fields render when tenant url present')
assert.doesNotMatch(text(tenantForm), /商户端/, 'tenant url explanatory hint removed')
const customForm = renderToString(h(EnvForm, { settings: { ...SETTINGS, webUsername: 'ops', backendUsername: 'svc' }, onSaved: noop, onCancel: noop }))
assert.equal(count(customForm, /placeholder="ops"/g), 2); assert.equal(count(customForm, /placeholder="svc"/g), 2, 'configured defaults used as placeholders')
console.log('✓ EnvForm render (new/edit/legacy/tenant)')

// ---- 表单数据语义
const fresh = { ...formFromEnv(ENV, SETTINGS) }
assert.equal(fresh.businessWebUsername, 'devuser'); assert.equal(fresh.adminWebUsername, ''); assert.equal(fresh.adminWebPassword, ''); assert.equal(fresh.tenantUrl, '')
const edited = buildInput(fresh, false)
assert.equal(edited.businessWebUsername, 'devuser'); assert.equal(edited.adminWebUsername, '', 'empty username on edit = reset to default')
assert.equal(edited.changeNote, ''); assert.equal(edited.tenantUrl, '')
for (const key of ['adminWebPassword', 'businessWebPassword', 'adminBackendPassword', 'tenantWebPassword', 'tenantWebUsername']) assert.equal(key in edited, false, 'no password / tenant keys when untouched: ' + key)
fresh.adminWebPassword = 'npw'; fresh.clear.businessWebPassword = true; fresh.tenantUrl = 'https://t.example.com'; fresh.tenantWebPassword = 'tpw'
const edited2 = buildInput(fresh, false)
assert.equal(edited2.adminWebPassword, 'npw'); assert.equal(edited2.businessWebPassword, '', 'clear flag → empty string (inherit admin)')
assert.equal(edited2.tenantWebPassword, 'tpw'); assert.equal(edited2.tenantBackendUsername, ''); assert.equal(edited2.tenantWebPassword !== undefined, true)
const created = buildInput({ ...fresh, id: ' Dev ', name: 'x', businessWebUsername: '', adminWebPassword: 'pw', businessWebPassword: '', tenantUrl: '' }, true)
assert.equal(created.id, 'dev'); assert.equal(created.adminWebPassword, 'pw'); assert.equal('businessWebPassword' in created, false, 'empty password on create = inherit')
assert.equal('tenantWebPassword' in created, false); assert.equal('changeNote' in created, false); assert.equal(created.businessWebUsername, undefined, 'empty username on create = default')
console.log('✓ formFromEnv / buildInput semantics')

// ---- 默认账号设置弹窗
const settingsHtml = renderToString(h(SettingsDialog, { settings: SETTINGS, onClose: noop, onSaved: noop }))
assert.match(settingsHtml, /role="dialog"/); assert.match(settingsHtml, /默认账号/); assert.match(settingsHtml, /默认 Web 账号/); assert.match(settingsHtml, /默认后端账号/); assert.match(settingsHtml, /默认后端密码/)
assert.match(settingsHtml, /留空恢复 admin/); assert.match(settingsHtml, /留空恢复 sopuser/); assert.match(settingsHtml, /已设置；留空保持不变/); assert.match(settingsHtml, /清除默认后端密码/)
assert.match(settingsHtml, /value="admin"/); assert.match(settingsHtml, /value="sopuser"/)
const settingsNoPw = renderToString(h(SettingsDialog, { settings: { ...SETTINGS, hasDefaultBackendPassword: false }, onClose: noop, onSaved: noop }))
assert.doesNotMatch(settingsNoPw, /清除默认后端密码/); assert.match(settingsNoPw, /未设置；后端密码默认同管理面 Web 密码/)
console.log('✓ SettingsDialog render')

// ---- 统计 / 搜索
const statsHtml = renderToString(h(Stats, { envs: [ENV, withTenant, legacy] }))
const statsText = text(statsHtml)
assert.match(statsText, /环境总数/); assert.match(statsText, /含租户面/); assert.match(statsText, /自定义账号/); assert.match(statsText, /缺少管理面密码/)
assert.equal(count(statsHtml, /dem-stat-warn/g), 1, 'missing admin password counter is highlighted')
assert.equal(matches(ENV, 'devuser'), true); assert.equal(matches(ENV, 'sopuser ADMIN'), true); assert.equal(matches(ENV, 'zzz'), false); assert.equal(matches(ENV, ''), true)
console.log('✓ Stats / matches')

jump(ctx, 'https://dev.example.com/', false)
assert.deepEqual(opened.at(-1), { kind: 'browser', opts: { params: { url: 'https://dev.example.com/' } } })
jump(ctx, 'https://dev.example.com/', true)
assert.equal(windowOpenCalls.at(-1).url, 'https://dev.example.com/'); assert.equal(windowOpenCalls.at(-1).target, '_blank')
jump(ctx, '', false); assert.equal(opened.length, 1, 'empty url ignored')
activePanelId = 'env-manager'
assert.equal(jumpInAppFromPage(ctx, 'https://admin.dev.example.com/'), true)
assert.equal(opened.at(-1).kind, 'browser'); assert.deepEqual(selectedPanels.at(-1), 'conversation')
activePanelId = 'conversation'
jumpInAppFromPage(ctx, 'https://admin.dev.example.com/')
assert.equal(selectedPanels.length, 2, 'no switch when already on conversation')
const broken = { sidebarRight: { openTab() { throw new Error('no sidebar') } }, layout: ctx.layout }
assert.equal(jumpInAppFromPage(broken, 'https://x.example.com/'), false); assert.equal(windowOpenCalls.at(-1).url, 'https://x.example.com/')
openPanel(ctx, 's9'); assert.deepEqual(opened.at(-1), { sessionId: 's9', kind: 'env-manager', opts: undefined })
openPanel(ctx); assert.equal(opened.at(-1).kind, 'env-manager')
assert.equal(openMainPage(ctx), true); assert.equal(selectedPanels.at(-1), 'env-manager')
console.log('✓ jump / jumpInAppFromPage / openPanel / openMainPage')

const list = await fetchEnvs(); assert.equal(list.envs.length, 1); assert.deepEqual(list.settings, SETTINGS)
const empty = await fetchEnvs(); assert.equal(empty.settings.webUsername, 'admin')
const accounts = await getAccounts('dev'); assert.equal(accounts.web.admin.password, 'adminpw'); assert.equal(accounts.backend.business.source, 'config')
const saved = await saveSettings({ webUsername: 'ops', backendUsername: 'svc' }); assert.equal(saved.webUsername, 'ops'); assert.equal(saved.backendUsername, 'svc')
await api('/envs', { body: { id: 'x' } })
assert.equal(fetchCalls.at(-1).init.method, 'POST'); assert.equal(fetchCalls.at(-1).init.headers['content-type'], 'application/json')
await assert.rejects(api('/nope'), /not found/)
assert.match(formatTime('2026-12-01T07:00:00.000Z'), /12-01 \d\d:\d\d/); assert.equal(formatTime(''), '—')
console.log('✓ api helpers / formatTime')

console.log('\nALL CLIENT SMOKE TESTS PASSED')

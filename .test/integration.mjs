// Integration test: full Host flow (store + tools + command + HTTP routes) against an in-memory ctx.
import assert from 'node:assert/strict'
import { apply, fallbackRequestTrust, name, inject } from '../index.js'

// ---- in-memory ctx ----
const makeTable = () => {
  const kv = new Map()
  return {
    kv,
    get: (k) => kv.get(k),
    entries: () => kv.entries(),
    keys: () => kv.keys(),
    put: async (k, v) => { kv.set(k, structuredClone(v)) },
    delete: async (k) => kv.delete(k),
  }
}
const envsTable = makeTable()
const settingsTable = makeTable()
const tables = { envs: envsTable, settings: settingsTable }
const creds = new Map()
const tools = new Map()
const commands = new Map()
const routes = []
let rejectionMode = undefined // undefined | 401 | 403

const connection = { requestRejection: () => rejectionMode }
const ctx = {
  effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
  get(service) { return service === 'connection' ? connection : ctx[service] },
  inject(deps, cb) { assert.ok(deps.every((d) => d in ctx), `missing injected service ${deps}`); cb(ctx); return ctx },
  tools: { register: (def) => { tools.set(def.name, def); return () => tools.delete(def.name) } },
  commands: { register: (def) => { commands.set(def.name, def); return () => commands.delete(def.name) } },
  webServer: { register: (route) => { routes.push(route); return () => {} } },
  storageDomain: { open: async () => ({ name: 'envmanager', table: (n) => tables[n], close: async () => {} }) },
  credentials: {
    readRecord: async (key) => creds.get(key),
    modifyRecord: async (key, mutate) => { const next = await mutate(creds.get(key)); if (next) creds.set(key, next); else creds.delete(key); return next },
    deleteRecord: async (key) => creds.delete(key),
  },
}

assert.equal(name, 'env-manager')
assert.deepEqual(inject, ['tools', 'storageDomain', 'credentials'])
apply(ctx)
assert.equal(tools.size, 6, 'six tools registered')
for (const tool of ['env_list', 'env_get', 'env_save', 'env_settings', 'env_delete', 'env_open']) assert.ok(tools.has(tool), tool)
assert.ok(commands.has('env'))
assert.equal(routes.length, 1)
assert.equal(routes[0].path, '/api/env-manager')
assert.equal(routes[0].kind, 'prefix')
console.log('✓ apply registers 6 tools, /env command, prefix route')

// ---- HTTP helpers ----
async function call(method, url, body, headers = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const request = { method, url, headers, async *[Symbol.asyncIterator]() { yield* chunks } }
  let status = 0
  let payload = ''
  const response = { writeHead(s, h) { status = s; assert.equal(h['content-type'], 'application/json; charset=utf-8') }, end(b) { payload = b } }
  await routes[0].handler(request, response)
  return { status, body: JSON.parse(payload) }
}

// auth guard (connection service present)
rejectionMode = 401
let r = await call('GET', '/api/env-manager/envs'); assert.equal(r.status, 401); assert.equal(r.body.code, 'env/unauthenticated')
rejectionMode = 403
r = await call('GET', '/api/env-manager/envs'); assert.equal(r.status, 403); assert.equal(r.body.code, 'env/forbidden')
rejectionMode = undefined
console.log('✓ auth guard via connection (401 / 403)')

// auth guard fallback: older DSH without connection.requestRejection
const savedGet = ctx.get.bind(ctx)
ctx.get = (s) => (s === 'connection' ? undefined : savedGet(s))
assert.deepEqual(fallbackRequestTrust({ headers: {} }, ctx).code, 'env/forbidden', 'missing Host rejected')
assert.match(fallbackRequestTrust({ headers: {} }, ctx).error, /Host/)
r = await call('GET', '/api/env-manager/envs', undefined, {}); assert.equal(r.status, 403); assert.match(r.body.error, /Host/)
const loopback = ['127.0.0.1:51429', 'localhost:51429', '[::1]:51429', '127.1.2.3:51429']
for (const host of loopback) {
  r = await call('GET', '/api/env-manager/envs', undefined, { host }); assert.equal(r.status, 200, `loopback ${host}`)
  r = await call('GET', '/api/env-manager/envs', undefined, { host, origin: `http://${host}` }); assert.equal(r.status, 200, `same-origin ${host}`)
}
const rejected = [
  [{ host: 'evil.example.com:51429' }, /本机访问/],
  [{ host: '127.0.0.1.evil.com' }, /本机访问/],
  [{ host: '127.0.0.1@evil.com' }, /本机访问/],
  [{ host: '192.168.1.5:51429' }, /本机访问/],
  [{ host: '127.0.0.1:51429', 'sec-fetch-site': 'cross-site' }, /跨站/],
  [{ host: '127.0.0.1:51429', origin: 'http://evil.example.com' }, /跨站/],
  [{ host: '127.0.0.1:51429', origin: 'null' }, /Origin/],
  [{ host: '127.0.0.1:51429', origin: 'file://' }, /Origin/],
  [{ host: '127.0.0.1:51429', origin: 'http://127.0.0.1:51430' }, /跨站/],
  [{ host: '127.0.0.1:51429', origin: 'https://127.0.0.1' }, /跨站/],
  [{ host: 'localhost:51429', origin: 'http://127.0.0.1:51429' }, /跨站/],
]
for (const [headers, pattern] of rejected) {
  r = await call('GET', '/api/env-manager/envs', undefined, headers)
  assert.equal(r.status, 403, JSON.stringify(headers)); assert.equal(r.body.code, 'env/forbidden'); assert.match(r.body.error, pattern)
}
r = await call('GET', '/api/env-manager/envs', undefined, { host: '127.0.0.1:51429', 'sec-fetch-site': 'same-origin' }); assert.equal(r.status, 200)
r = await call('GET', '/api/env-manager/envs', undefined, { host: '127.0.0.1:51429', 'sec-fetch-site': 'none' }); assert.equal(r.status, 200)
// scheme may differ (HTTP behind an HTTPS proxy) — same rule as DSH
r = await call('GET', '/api/env-manager/envs', undefined, { host: '127.0.0.1:51429', origin: 'https://127.0.0.1:51429' }); assert.equal(r.status, 200)
// bind address: webServer.host is accepted on any port
ctx.webServer = { host: '192.168.1.5' }
r = await call('GET', '/api/env-manager/envs', undefined, { host: '192.168.1.5:51429' }); assert.equal(r.status, 200)
r = await call('GET', '/api/env-manager/envs', undefined, { host: '192.168.1.6:51429' }); assert.equal(r.status, 403)
delete ctx.webServer
// Fetch-style Headers object
assert.equal(fallbackRequestTrust({ headers: new Headers({ host: '127.0.0.1:51429', origin: 'http://evil.example.com' }) }, ctx).status, 403)
assert.equal(fallbackRequestTrust({ headers: new Headers({ host: '[::1]:51429' }) }, ctx), undefined)
ctx.get = savedGet
console.log('✓ auth guard fallback (loopback / bind address / cross-site / origin fence)')

// empty list + default settings
r = await call('GET', '/api/env-manager/envs')
assert.equal(r.status, 200); assert.deepEqual(r.body.result.envs, [])
const DEFAULTS_VIEW = { webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root', hasDefaultBackendPassword: false, hasDefaultServerPassword: false }
assert.deepEqual(r.body.result.settings, DEFAULTS_VIEW)
r = await call('GET', '/api/env-manager/settings'); assert.equal(r.status, 200); assert.deepEqual(r.body.result.settings, DEFAULTS_VIEW)
console.log('✓ GET /envs empty, default settings')

// create via HTTP — admin web password required
r = await call('POST', '/api/env-manager/envs', { id: 'My Dev', name: '开发环境', version: 'v1.0.0', businessUrl: 'https://dev.example.com', adminUrl: 'https://admin.dev.example.com' })
assert.equal(r.status, 400); assert.equal(r.body.code, 'env/admin-password-required')
r = await call('POST', '/api/env-manager/envs', { id: 'My Dev', name: '开发环境', version: 'v1.0.0', businessUrl: 'https://dev.example.com', adminUrl: 'https://admin.dev.example.com', adminWebPassword: 'adminpw' })
assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.result.created, true)
const dev = r.body.result.env
assert.equal(dev.id, 'my-dev')
assert.deepEqual(dev.planes.admin.web, { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' })
assert.deepEqual(dev.planes.business.web, { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' }, 'business web inherits admin web password')
assert.deepEqual(dev.planes.business.backend, { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' }, 'backend password inherits admin web password')
assert.equal(dev.planes.tenant, undefined)
assert.equal(dev.missingAdminPassword, false)
assert.equal(JSON.stringify(dev).includes('adminpw'), false, 'password hidden in list view')
assert.deepEqual(creds.get('envmanager/my-dev'), { kind: 'grant', payload: { web: { admin: 'adminpw' }, backend: {}, server: {} } })
assert.equal(JSON.stringify(envsTable.get('my-dev')).includes('adminpw'), false, 'no plaintext password in storage record')
console.log('✓ POST /envs creates env + credential grant')

// bad JSON / validation
r = await call('POST', '/api/env-manager/envs', '{not json'); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-json')
r = await call('POST', '/api/env-manager/envs', { id: 'x' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/missing-field')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', businessUrl: 'https://b.example.com' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/missing-field', 'adminUrl required')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', businessUrl: 'javascript:alert(1)', adminUrl: 'https://a.example.com' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-url')
console.log('✓ validation errors → 400 with codes')

// secrets endpoint (effective accounts)
r = await call('GET', '/api/env-manager/envs/my-dev/secrets')
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.deepEqual(r.body.result.accounts, {
  web: { admin: { username: 'admin', password: 'adminpw', source: 'custom' }, business: { username: 'admin', password: 'adminpw', source: 'admin' } },
  backend: { admin: { username: 'sopuser', password: 'adminpw', source: 'admin' }, business: { username: 'sopuser', password: 'adminpw', source: 'admin' } },
})
console.log('✓ GET /envs/:id/secrets')

// get by id (also via slug fallback)
r = await call('GET', '/api/env-manager/envs/My%20Dev'); assert.equal(r.status, 200); assert.equal(r.body.result.env.id, 'my-dev')
r = await call('GET', '/api/env-manager/envs/nope'); assert.equal(r.status, 404); assert.equal(r.body.code, 'env/not-found')
console.log('✓ GET /envs/:id (+404)')

// update: version bump records history; tenant plane + per-plane passwords; admin web password cannot be cleared
r = await call('POST', '/api/env-manager/envs/my-dev', { version: 'v1.1.0', changeNote: '升级', tenantUrl: 'https://tenant.dev.example.com', businessWebPassword: 'bizpw', adminBackendPassword: 'beadmin', businessWebUsername: 'biz' })
assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.result.created, false)
let upd = r.body.result.env
assert.equal(upd.version, 'v1.1.0'); assert.equal(upd.versionHistory.length, 1); assert.equal(upd.versionHistory[0].version, 'v1.0.0'); assert.equal(upd.versionHistory[0].note, '升级')
assert.equal(upd.planes.business.web.username, 'biz'); assert.equal(upd.planes.business.web.passwordSource, 'custom')
assert.equal(upd.planes.admin.web.passwordSource, 'custom', 'omitted admin web password kept')
assert.equal(upd.planes.tenant.web.passwordSource, 'admin', 'tenant web inherits admin web password')
assert.equal(upd.planes.admin.backend.passwordSource, 'custom'); assert.equal(upd.planes.business.backend.passwordSource, 'admin')
assert.deepEqual(creds.get('envmanager/my-dev'), { kind: 'grant', payload: { web: { admin: 'adminpw', business: 'bizpw' }, backend: { admin: 'beadmin' }, server: {} } })
r = await call('POST', '/api/env-manager/envs/my-dev', { adminWebPassword: '' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/admin-password-required')
r = await call('POST', '/api/env-manager/envs/my-dev', { businessWebPassword: '' }); assert.equal(r.status, 200)
assert.equal(r.body.result.env.planes.business.web.passwordSource, 'admin', 'cleared business password inherits again')
r = await call('POST', '/api/env-manager/envs/my-dev', { tenantWebPassword: 'tp', tenantUrl: '' }); assert.equal(r.status, 200)
upd = r.body.result.env
assert.equal(upd.planes.tenant, undefined)
assert.equal(creds.get('envmanager/my-dev').payload.web.tenant, undefined, 'tenant secrets dropped with the plane')
// id mismatch in body is rejected (path id wins)
r = await call('POST', '/api/env-manager/envs/my-dev', { id: 'other', name: '改名' })
assert.equal(r.status, 200); assert.equal(r.body.result.env.id, 'my-dev'); assert.equal(r.body.result.env.name, '改名')
console.log('✓ POST /envs/:id updates, history, password rules')

// ---- tools ----
const exec = { agent: undefined, signal: new AbortController().signal }
let out = await tools.get('env_list').execute({}, exec)
assert.equal(JSON.parse(out).envs.length, 1); assert.equal(JSON.parse(out).settings.webUsername, 'admin')
out = await tools.get('env_get').execute({ id: 'my-dev' }, exec)
assert.equal(JSON.parse(out).env.planes.admin.web.password, undefined)
out = await tools.get('env_get').execute({ id: 'my-dev', revealSecrets: true }, exec)
assert.equal(JSON.parse(out).env.planes.admin.web.password, 'adminpw'); assert.equal(JSON.parse(out).env.planes.business.web.password, 'adminpw')
await assert.rejects(tools.get('env_save').execute({ id: 'test', name: '测试环境', businessUrl: 'https://test.example.com', adminUrl: 'https://admin.test.example.com' }, exec), (e) => e.code === 'env/admin-password-required')
out = await tools.get('env_save').execute({ id: 'test', name: '测试环境', businessUrl: 'https://test.example.com', adminUrl: 'https://admin.test.example.com', adminWebPassword: 'tpw', tags: 'qa, web' }, exec)
assert.equal(JSON.parse(out).created, true)
out = await tools.get('env_open').execute({ id: 'test', plane: 'tenant' }, exec).catch((e) => e.code)
assert.equal(out, 'env/plane-missing')
out = await tools.get('env_open').execute({ id: 'test', plane: 'business' }, exec)
assert.ok(out.includes('[https://test.example.com](https://test.example.com)'), 'env_open returns clickable markdown link')
assert.ok(out.includes('Web admin（密码已保存）'), out); assert.ok(out.includes('后端 sopuser（密码已保存）'), out)
out = await tools.get('env_open').execute({ id: 'test' }, exec)
assert.ok(!out.includes('租户面'), 'env_open all omits unconfigured tenant plane'); assert.ok(out.includes('管理面'))
// presentCall masks every *password parameter
const presented = tools.get('env_save').presentCall({ id: 'x', adminWebPassword: 'p', businessBackendPassword: 'q', name: 'n' })
assert.equal(presented.rawInput.adminWebPassword, '***'); assert.equal(presented.rawInput.businessBackendPassword, '***'); assert.equal(presented.rawInput.name, 'n')
assert.equal(JSON.stringify(presented).includes('"p"'), false)
console.log('✓ tools env_list/env_get/env_save/env_open + masking')

// env_settings — defaults are configurable
out = await tools.get('env_settings').execute({}, exec)
assert.deepEqual(JSON.parse(out).settings, DEFAULTS_VIEW)
out = await tools.get('env_settings').execute({ backendUsername: 'svc', backendPassword: 'be-default' }, exec)
assert.deepEqual(JSON.parse(out).settings, { ...DEFAULTS_VIEW, backendUsername: 'svc', hasDefaultBackendPassword: true })
assert.deepEqual(creds.get('envmanager/defaults'), { kind: 'grant', payload: { backendPassword: 'be-default' } })
out = await tools.get('env_get').execute({ id: 'test' }, exec)
assert.equal(JSON.parse(out).env.planes.admin.backend.username, 'svc'); assert.equal(JSON.parse(out).env.planes.admin.backend.passwordSource, 'config', 'default backend password wins over admin web password')
assert.equal(JSON.parse(out).settings.backendUsername, 'svc')
out = await tools.get('env_settings').execute({ webUsername: '' }, exec)
assert.equal(JSON.parse(out).settings.webUsername, 'admin', 'empty string restores built-in default')
out = await tools.get('env_settings').execute({ backendPassword: '' }, exec)
assert.equal(JSON.parse(out).settings.hasDefaultBackendPassword, false); assert.equal(creds.has('envmanager/defaults'), false)
console.log('✓ env_settings')

// legacy (v1) record + legacy secrets still read correctly and migrate on save
envsTable.put('legacy', { id: 'legacy', name: '旧环境', version: 'v0.9.0', businessUrl: 'https://old.example.com', loginUsername: 'olduser', adminUsername: 'root', tags: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', history: [] })
creds.set('envmanager/legacy', { kind: 'grant', payload: { loginPassword: 'legacy1', adminPassword: 'legacy2' } })
out = await tools.get('env_get').execute({ id: 'legacy', revealSecrets: true }, exec)
let legacy = JSON.parse(out).env
assert.equal(legacy.planes.admin, undefined, 'no admin url in legacy record'); assert.equal(legacy.missingAdminPassword, true)
assert.equal(legacy.planes.business.web.username, 'olduser'); assert.equal(legacy.planes.business.web.password, 'legacy1'); assert.equal(legacy.planes.business.web.passwordSource, 'custom')
assert.equal(legacy.planes.business.backend.username, 'svc'); assert.equal(legacy.planes.business.backend.password, 'legacy2', 'defaults cleared earlier → falls back to admin web password'); assert.equal(legacy.planes.business.backend.passwordSource, 'admin')
out = await tools.get('env_save').execute({ id: 'legacy', adminUrl: 'https://admin.old.example.com', businessBackendPassword: 'ob' }, exec)
legacy = JSON.parse(out).saved
assert.equal(legacy.planes.admin.web.username, 'root'); assert.equal(legacy.planes.admin.web.hasPassword, true); assert.equal(legacy.planes.admin.web.passwordSource, 'custom'); assert.equal(legacy.planes.admin.web.password, undefined, 'save result never reveals passwords')
assert.equal(legacy.missingAdminPassword, false)
const stored = envsTable.get('legacy')
assert.equal(stored.loginUsername, undefined); assert.equal(stored.adminUsername, undefined)
assert.equal(stored.businessWebUsername, 'olduser'); assert.equal(stored.adminWebUsername, 'root')
assert.deepEqual(creds.get('envmanager/legacy'), { kind: 'grant', payload: { web: { admin: 'legacy2', business: 'legacy1' }, backend: { business: 'ob' }, server: {} } })
console.log('✓ legacy record migration')

// ---- server kind ----
r = await call('POST', '/api/env-manager/envs', { id: 'dns', name: 'DNS 服务器', kind: 'server' })
assert.equal(r.status, 400); assert.equal(r.body.code, 'env/missing-field', 'host required')
r = await call('POST', '/api/env-manager/envs', { id: 'dns', name: 'DNS 服务器', kind: 'server', host: 'http://192.168.1.53/', port: 70000 })
assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-host')
r = await call('POST', '/api/env-manager/envs', { id: 'dns', name: 'DNS 服务器', kind: 'server', host: 'dns.internal.example.com:53', service: 'DNS / DHCP', serverPassword: 'dnspw', tags: 'infra' })
assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.result.created, true)
const dns = r.body.result.env
assert.equal(dns.kind, 'server'); assert.equal(dns.kindLabel, '服务器'); assert.equal(dns.planes, undefined)
assert.equal(dns.server.host, 'dns.internal.example.com'); assert.equal(dns.server.port, 53); assert.equal(dns.server.access, 'ssh'); assert.equal(dns.server.accessLabel, 'SSH'); assert.equal(dns.server.service, 'DNS / DHCP')
assert.deepEqual(dns.server.account, { username: 'root', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' })
assert.equal(JSON.stringify(dns).includes('dnspw'), false)
assert.deepEqual(creds.get('envmanager/dns'), { kind: 'grant', payload: { web: {}, backend: {}, server: { password: 'dnspw' } } })
assert.equal(envsTable.get('dns').businessUrl, undefined, 'server record has no plane urls')
r = await call('GET', '/api/env-manager/envs/dns/secrets')
assert.deepEqual(r.body.result.accounts, { server: { username: 'root', password: 'dnspw', source: 'custom' } })
// server password does NOT inherit; default server password is configurable
await call('POST', '/api/env-manager/envs', { id: 'jump', name: '跳板机', kind: 'server', host: '10.0.0.1', access: 'rdp' })
r = await call('GET', '/api/env-manager/envs/jump/secrets'); assert.deepEqual(r.body.result.accounts, { server: { username: 'root', password: null, source: 'none' } })
r = await call('POST', '/api/env-manager/settings', { serverPassword: 'infra-default', serverUsername: 'ops' })
assert.deepEqual(r.body.result.settings, { ...DEFAULTS_VIEW, backendUsername: 'svc', serverUsername: 'ops', hasDefaultServerPassword: true })
assert.deepEqual(creds.get('envmanager/defaults'), { kind: 'grant', payload: { serverPassword: 'infra-default' } })
r = await call('GET', '/api/env-manager/envs/jump/secrets'); assert.deepEqual(r.body.result.accounts, { server: { username: 'ops', password: 'infra-default', source: 'config' } })
// update server: consoleUrl switches default access, explicit access wins
r = await call('POST', '/api/env-manager/envs/dns', { consoleUrl: 'https://dns.internal.example.com:8443/', access: 'other', serverUsername: 'bind' })
assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.result.env.server.access, 'other'); assert.equal(envsTable.get('dns').serverUsername, 'bind', 'raw username stored on record')
assert.equal(r.body.result.env.server.account.username, 'bind'); assert.equal(r.body.result.env.server.account.usernameSource, 'custom')
// switch server → web requires admin web password; web → server drops plane secrets
r = await call('POST', '/api/env-manager/envs/dns', { kind: 'web', businessUrl: 'https://dns-web.example.com', adminUrl: 'https://dns-admin.example.com' })
assert.equal(r.status, 400); assert.equal(r.body.code, 'env/admin-password-required')
r = await call('POST', '/api/env-manager/envs/dns', { kind: 'web', businessUrl: 'https://dns-web.example.com', adminUrl: 'https://dns-admin.example.com', adminWebPassword: 'webpw' })
assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.result.env.kind, 'web'); assert.equal(r.body.result.env.server, undefined); assert.equal(r.body.result.env.planes.admin.web.passwordSource, 'custom')
assert.deepEqual(creds.get('envmanager/dns'), { kind: 'grant', payload: { web: { admin: 'webpw' }, backend: {}, server: {} } }, 'server password dropped on switch')
r = await call('POST', '/api/env-manager/envs/dns', { kind: 'server', host: '10.9.9.9' })
assert.equal(r.status, 200); assert.equal(r.body.result.env.kind, 'server'); assert.equal(r.body.result.env.planes, undefined); assert.equal(r.body.result.env.server.account.username, 'ops')
assert.deepEqual(creds.get('envmanager/dns'), { kind: 'grant', payload: { web: {}, backend: {}, server: {} } }, 'plane passwords dropped on switch')
console.log('✓ server kind via HTTP (create / secrets / settings / update / kind switch)')

// tools for server kind
out = await tools.get('env_open').execute({ id: 'jump' }, exec)
assert.ok(out.includes('服务器'), out); assert.ok(out.includes('- 主机：10.0.0.1')); assert.ok(out.includes('登录方式：远程桌面')); assert.ok(out.includes('`mstsc /v:10.0.0.1`'), out)
out = await tools.get('env_open').execute({ id: 'dns', plane: 'business' }, exec).catch((e) => e.code)
assert.equal(out, 'env/plane-missing', 'plane param rejected for servers')
out = await tools.get('env_get').execute({ id: 'dns', revealSecrets: true }, exec)
assert.equal(JSON.parse(out).env.server.account.password, 'infra-default', 'no own password → default server password'); assert.equal(JSON.parse(out).env.server.account.passwordSource, 'config')
out = await tools.get('env_save').execute({ id: 'ntp', name: 'NTP 服务器', kind: 'server', host: 'ntp.example.com', port: 123, serverPassword: 'ntppw' }, exec)
assert.equal(JSON.parse(out).created, true); assert.equal(JSON.parse(out).saved.server.port, 123)
out = await tools.get('env_open').execute({ id: 'ntp' }, exec)
assert.ok(out.includes('- 主机：ntp.example.com:123'), out); assert.ok(out.includes('`ssh ops@ntp.example.com -p 123`'), out)
out = await tools.get('env_settings').execute({ serverPassword: '' }, exec)
assert.equal(JSON.parse(out).settings.hasDefaultServerPassword, false); assert.equal(creds.has('envmanager/defaults'), false)
const slash = commands.get('env')
let srvRes = await slash.handler({ rawInput: '' }); assert.match(srvRes.text, /服务器 ops/, 'list header shows default server account'); assert.match(srvRes.text, /- jump  跳板机.*服务器  10\.0\.0\.1  远程桌面/s)
srvRes = await slash.handler({ rawInput: 'ntp --reveal' }); assert.match(srvRes.text, /主机：ntp\.example\.com:123/); assert.match(srvRes.text, /登录方式：SSH/); assert.match(srvRes.text, /密码：ntppw/); assert.match(srvRes.text, /登录命令：ssh ops@ntp\.example\.com -p 123/)
console.log('✓ server kind tools + /env')

// ---- /env command ----
const cmd = commands.get('env')
let res = await cmd.handler({ rawInput: '' }); assert.equal(res.kind, 'success'); assert.match(res.text, /my-dev/); assert.match(res.text, /默认账号/); assert.match(res.text, /legacy/); assert.doesNotMatch(res.text, /⚠ 缺少管理面 Web 密码/, 'legacy env already migrated')
assert.equal(res.text.includes('adminpw'), false)
res = await cmd.handler({ rawInput: 'my-dev' }); assert.equal(res.kind, 'success'); assert.match(res.text, /--reveal/); assert.equal(res.text.includes('adminpw'), false)
res = await cmd.handler({ rawInput: 'my-dev --reveal' }); assert.equal(res.kind, 'success'); assert.match(res.text, /adminpw/); assert.match(res.text, /同管理面 Web 密码/)
res = await cmd.handler({ rawInput: 'missing' }); assert.equal(res.kind, 'error')
console.log('✓ /env command (list / detail / --reveal / error)')

// delete via HTTP removes credentials too (defaults record stays)
r = await call('DELETE', '/api/env-manager/envs/my-dev')
assert.equal(r.status, 200); assert.equal(envsTable.kv.has('my-dev'), false); assert.equal(creds.has('envmanager/my-dev'), false); assert.equal(creds.has('envmanager/defaults'), false)
console.log('✓ DELETE /envs/:id removes record + credentials')

console.log('\nALL INTEGRATION TESTS PASSED')

// Integration test (v5 component model + type registry): full Host flow (store + tools + /env command + HTTP routes) against an in-memory ctx.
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
const typesTable = makeTable()
const tables = { envs: envsTable, settings: settingsTable, types: typesTable }
const creds = new Map()
const tools = new Map()
const commands = new Map()
const routes = []
let rejectionMode = undefined // undefined | 401 | 403
let connectionHidden = false

const connection = { requestRejection: () => rejectionMode }
const ctx = {
  effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
  get(service) { if (service === 'connection') return connectionHidden ? undefined : connection; return ctx[service] },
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
const exec = { agent: undefined, signal: undefined }
const TOOL_NAMES = ['env_list', 'env_get', 'env_save', 'env_component_set', 'env_component_remove', 'env_types', 'env_type_set', 'env_type_delete', 'env_settings', 'env_delete', 'env_open', 'env_type_restore', 'env_check']

assert.equal(name, 'env-manager')
assert.deepEqual(inject, ['tools', 'storageDomain', 'credentials'])
apply(ctx, { extraTypes: [{ key: 'bastion', label: '堡垒机', category: 'server' }] })
assert.equal(tools.size, 13, 'thirteen tools registered')
for (const [toolName, tool] of tools) {
  for (const [key, param] of Object.entries(tool.parameters || {})) assert.notEqual(param.required, false, `${toolName}.${key}: DSH rejects required: false — optional parameters must omit the field`)
}
for (const tool of TOOL_NAMES) assert.ok(tools.has(tool), tool)
assert.ok(commands.has('env'))
assert.equal(routes.length, 1)
assert.equal(routes[0].path, '/api/env-manager')
assert.equal(routes[0].kind, 'prefix')
console.log('✓ apply registers 13 tools, /env command, prefix route')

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
const run = (tool, args) => tools.get(tool).execute(args, exec)

// auth guard (connection service present)
rejectionMode = 401
let r = await call('GET', '/api/env-manager/envs'); assert.equal(r.status, 401); assert.equal(r.body.code, 'env/unauthenticated')
rejectionMode = 403
r = await call('GET', '/api/env-manager/envs'); assert.equal(r.status, 403); assert.equal(r.body.code, 'env/forbidden')
rejectionMode = undefined
console.log('✓ auth guard via connection (401 / 403)')

// auth guard fallback (no connection service): loopback / bind address / cross-site / origin fence
connectionHidden = true
const LOOPBACK = { host: '127.0.0.1:51429' }
r = await call('GET', '/api/env-manager/envs', undefined, {}); assert.equal(r.status, 403); assert.equal(r.body.error, '请求缺少 Host 头，已拒绝。')
for (const host of ['127.0.0.1:51429', 'localhost:51429', '[::1]:51429', '127.1.2.3:51429']) {
  r = await call('GET', '/api/env-manager/envs', undefined, { host, origin: `http://${host}` }); assert.equal(r.status, 200, host)
}
const rejected = [
  [{ host: 'evil.example.com:51429' }, '当前 DSH 版本没有连接服务，无法校验登录；环境管理接口只允许本机访问。'],
  [{ host: '127.0.0.1.evil.com:51429' }, '当前 DSH 版本没有连接服务，无法校验登录；环境管理接口只允许本机访问。'],
  [{ host: '127.0.0.1@evil.com:51429' }, '当前 DSH 版本没有连接服务，无法校验登录；环境管理接口只允许本机访问。'],
  [{ host: '192.168.1.5:51429' }, '当前 DSH 版本没有连接服务，无法校验登录；环境管理接口只允许本机访问。'],
  [{ host: '127.0.0.1:51429', 'sec-fetch-site': 'cross-site' }, '已拒绝跨站请求。'],
  [{ host: '127.0.0.1:51429', origin: 'https://evil.com' }, '已拒绝跨站请求。'],
  [{ host: '127.0.0.1:51429', origin: 'null' }, '请求的 Origin 无效，已拒绝。'],
  [{ host: '127.0.0.1:51429', origin: 'file:///' }, '请求的 Origin 无效，已拒绝。'],
  [{ host: '127.0.0.1:51429', origin: 'http://127.0.0.1:51430' }, '已拒绝跨站请求。'],
  [{ host: '127.0.0.1:51429', origin: 'https://127.0.0.1' }, '已拒绝跨站请求。'],
  [{ host: 'localhost:51429', origin: 'http://127.0.0.1:51429' }, '已拒绝跨站请求。'],
]
for (const [headers, error] of rejected) { r = await call('GET', '/api/env-manager/envs', undefined, headers); assert.equal(r.status, 403, JSON.stringify(headers)); assert.equal(r.body.error, error) }
r = await call('GET', '/api/env-manager/envs', undefined, { host: '127.0.0.1:51429', 'sec-fetch-site': 'same-origin', origin: 'https://127.0.0.1:51429' }); assert.equal(r.status, 200, 'origin scheme may differ from host scheme')
ctx.webServer = { host: '192.168.1.5', protocol: 'http:' }
r = await call('GET', '/api/env-manager/envs', undefined, { host: '192.168.1.5:51429' }); assert.equal(r.status, 200, 'bind address accepted')
r = await call('GET', '/api/env-manager/envs', undefined, { host: '192.168.1.6:51429' }); assert.equal(r.status, 403)
const headersObject = new Headers({ host: '127.0.0.1:51429', origin: 'http://127.0.0.1:51429' })
assert.equal(fallbackRequestTrust({ headers: headersObject }, { get: () => undefined }), undefined, 'Fetch Headers supported')
assert.equal(fallbackRequestTrust({ headers: { host: ['127.0.0.1:51429', 'x'] } }, { get: () => undefined }), undefined, 'array headers supported')
delete ctx.webServer
connectionHidden = false
console.log('✓ auth guard fallback (loopback / bind address / cross-site / origin fence)')

// types + empty state
r = await call('GET', '/api/env-manager/types'); assert.equal(r.status, 200); assert.equal(r.body.ok, true)
assert.deepEqual(r.body.result.types.map((t) => t.key), ['server', 'bastion'], 'fresh install: only 主机 is builtin (plus config extraTypes)')
assert.deepEqual(r.body.result.deleted, [])
assert.equal(r.body.result.types[0].builtin, true); assert.equal(r.body.result.types[0].label, '主机'); assert.deepEqual(r.body.result.types[0].required, { host: true })
assert.equal(r.body.result.types[1].builtin, false); assert.equal(r.body.result.types[1].category, 'server'); assert.deepEqual(r.body.result.types[1].required, { host: true }, 'config seed without required flags')
r = await call('GET', '/api/env-manager/envs'); assert.equal(r.status, 200)
assert.deepEqual(r.body.result.envs, [])
assert.deepEqual(r.body.result.settings, { webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root', hasDefaultBackendPassword: false, hasDefaultServerPassword: false, showSidebar: true, showHeaderButton: true, revealPasswords: false })
assert.equal(r.body.result.types.length, 2)
// the user adds web types (what the 1.5 upgrade does automatically for in-use former builtins)
for (const [key, label, extra] of [['admin', '管理面', {}], ['business', '业务面', {}], ['tenant', '租户面', {}], ['console', 'Web 控制台', { requireWebPassword: false }]]) {
  r = await call('POST', `/api/env-manager/types/${key}`, { label, category: 'web', ...extra }); assert.equal(r.status, 200, JSON.stringify(r.body))
}
r = await call('GET', '/api/env-manager/types')
assert.deepEqual(r.body.result.types.map((t) => t.key), ['server', 'admin', 'business', 'tenant', 'console', 'bastion'])
assert.equal(r.body.result.types[1].builtin, false, 'former builtins are ordinary custom types')
assert.deepEqual(r.body.result.types[1].required, { url: true, webPassword: true }, 'new web types default to url + web password')
assert.deepEqual(r.body.result.types[4].required, { url: true }, 'Web 控制台 only needs a url'); assert.deepEqual(r.body.result.types[5].required, { host: true })
r = await call('GET', '/api/env-manager/envs'); assert.equal(r.body.result.types.length, 6)
console.log('✓ GET /types (builtin 主机 only) + web types added by the user + GET /envs empty, default settings')

// create — admin web password comes from the admin component; web types need a url; url may be IP:端口 (auto http://); hostKey '#n' links to a host in the same batch
r = await call('POST', '/api/env-manager/envs', { id: 'My Dev', name: '开发环境', version: 'v1.0.0', tags: 'dev, web', components: [
  { type: 'admin', url: 'https://admin.dev.example.com', webPassword: 'adminpw' },
  { type: 'business', url: 'dev.example.com:31943', webUsername: 'devuser', webPassword: 'bizpw', hostKey: '#3' },
  { type: 'server', host: '192.168.1.53', service: 'DNS' },
  { type: 'console', url: '192.168.1.53:8443/', hostKey: '#3' },
] })
assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.ok, true)
assert.equal(r.body.result.created, true)
let env = r.body.result.env
assert.equal(env.id, 'my-dev')
assert.equal(env.name, '开发环境')
assert.deepEqual(env.tags, ['dev', 'web'])
assert.deepEqual(env.components.map((c) => c.key), ['admin', 'business', 'server', 'console'])
assert.equal(env.components[1].url, 'http://dev.example.com:31943', 'bare host:port is normalised to http://')
assert.equal(env.components[1].host.summary, '192.168.1.53'); assert.equal(env.components[1].host.loginCommand, 'ssh root@192.168.1.53')
assert.equal(env.components[3].url, 'http://192.168.1.53:8443/'); assert.equal(env.components[3].hostKey, 'server')
assert.deepEqual(env.components[2].links, [{ key: 'business', typeLabel: '业务面' }, { key: 'console', typeLabel: 'Web 控制台' }], 'host lists the web components linked to it')
assert.deepEqual(creds.get('envmanager/my-dev'), { kind: 'grant', payload: { components: { admin: { webPassword: 'adminpw' }, business: { webPassword: 'bizpw' } } } })
assert.equal(JSON.stringify(env).includes('adminpw'), false, 'no plaintext in view')
r = await call('POST', '/api/env-manager/envs', { id: 'bare', name: '空环境' })
assert.equal(r.status, 200); assert.equal(r.body.result.created, true); assert.deepEqual(r.body.result.env.components, [], 'components optional')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: 'nope' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-input')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'db' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/unknown-type')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'server' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/missing-field')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'admin', webPassword: 'pw' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/missing-field'); assert.match(r.body.error, /管理面.*地址/)
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'tenant', url: 'https://t' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/missing-field'); assert.match(r.body.error, /租户面.*Web 密码/, 'no admin password to inherit')
r = await call('POST', '/api/env-manager/envs', { id: 'con', name: 'X', components: [{ type: 'console', url: 'https://c' }] }); assert.equal(r.status, 200, 'Web 控制台 only needs a url'); assert.equal(r.body.result.env.components[0].typeLabel, 'Web 控制台')
r = await call('DELETE', '/api/env-manager/envs/con'); assert.equal(r.status, 200)
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'admin', url: 'javascript:alert(1)' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-url')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'admin', url: 'ssh://1.1.1.1:22' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-url'); assert.match(r.body.error, /主机/)
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'admin', url: 'https://a', hostKey: 'nope' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-host-link')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'admin', url: 'https://a' }, { type: 'tenant', url: 'https://t', hostKey: 'admin' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-host-link', 'a web component is not a host')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'server', host: '1.2.3.4:99999' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-port')
r = await call('POST', '/api/env-manager/envs', { id: 'x' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/missing-field')
r = await call('POST', '/api/env-manager/envs', { id: '1bad', name: 'X' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-id')
r = await call('POST', '/api/env-manager/envs', '{ bad json'); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-json')
assert.equal(envsTable.get('x'), undefined, 'failed creates leave no record')
console.log('✓ POST /envs creates env + credential grant; validation codes')

// secrets + get
r = await call('GET', '/api/env-manager/envs/my-dev/secrets'); assert.equal(r.status, 200)
let accounts = r.body.result.accounts
assert.deepEqual(accounts.admin, { web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom', password: 'adminpw' }, backend: { username: 'sopuser', usernameSource: 'default', hasPassword: false, passwordSource: 'none' } })
assert.equal(accounts.business.web.username, 'devuser'); assert.equal(accounts.business.web.password, 'bizpw'); assert.equal(accounts.business.web.passwordSource, 'custom', 'each web app carries its own password')
assert.equal(accounts.business.backend.passwordSource, 'none')
assert.equal(accounts.server.server.username, 'root'); assert.equal(accounts.server.server.hasPassword, false)
r = await call('GET', '/api/env-manager/envs/my-dev'); assert.equal(r.status, 200); assert.equal(r.body.result.env.id, 'my-dev'); assert.equal(r.body.result.settings.webUsername, 'admin'); assert.equal(r.body.result.types.length, 6)
assert.equal(r.body.result.env.components[1].web.hasPassword, true); assert.equal(r.body.result.env.components[1].web.password, undefined)
r = await call('GET', '/api/env-manager/envs/nope'); assert.equal(r.status, 404); assert.equal(r.body.code, 'env/not-found')
r = await call('GET', '/api/env-manager/whatever'); assert.equal(r.status, 404); assert.equal(r.body.code, 'env/not-found')
console.log('✓ GET /envs/:id/secrets, GET /envs/:id (+404)')

// update: components are replaced as a whole; omitted fields keep; '' clears; history
r = await call('POST', '/api/env-manager/envs/my-dev', { version: 'v1.1.0', changeNote: '升级', components: [
  { key: 'admin', url: 'https://admin2.dev.example.com' },
  { key: 'business', webPassword: 'bizpw', hostKey: 'server' },
  { key: 'server', host: '10.0.0.53', port: 2222 },
  { type: 'business', url: 'https://bi.dev.example.com', name: '报表服务', webPassword: 'bipw' },
  { key: 'console' },
] })
assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.result.created, false)
env = r.body.result.env
assert.equal(env.version, 'v1.1.0'); assert.deepEqual(env.versionHistory, [{ version: 'v1.0.0', note: '升级', at: env.versionHistory[0].at }])
assert.deepEqual(env.components.map((c) => c.key), ['admin', 'business', 'server', 'business-2', 'console'])
assert.equal(env.components[0].url, 'https://admin2.dev.example.com'); assert.equal(env.components[0].web.hasPassword, true, 'password carried by key')
assert.equal(env.components[1].url, 'http://dev.example.com:31943'); assert.equal(env.components[1].web.username, 'devuser'); assert.equal(env.components[1].web.passwordSource, 'custom')
assert.equal(env.components[1].host.summary, '10.0.0.53:2222'); assert.equal(env.components[1].host.loginCommand, 'ssh root@10.0.0.53 -p 2222', 'link follows the host after its address changed')
assert.deepEqual(env.components[2], { key: 'server', type: 'server', typeLabel: '主机', category: 'server', host: '10.0.0.53', port: 2222, service: 'DNS', account: env.components[2].account, links: [{ key: 'business', typeLabel: '业务面' }, { key: 'console', typeLabel: 'Web 控制台' }] })
assert.equal(env.components[3].name, '报表服务')
assert.equal(env.components[4].hostKey, 'server')
assert.deepEqual(creds.get('envmanager/my-dev').payload, { components: { admin: { webPassword: 'adminpw' }, business: { webPassword: 'bizpw' }, 'business-2': { webPassword: 'bipw' } } })
r = await call('POST', '/api/env-manager/envs/my-dev', { components: [{ key: 'business', webPassword: '' }, { key: 'admin' }, { key: 'business-2' }, { key: 'console' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/missing-field'); assert.match(r.body.error, /业务面.*Web 密码/, 'a required web password cannot be cleared (no inheritance)')
r = await call('POST', '/api/env-manager/types/business', { required: { url: true, webPassword: false } }); assert.equal(r.status, 200, JSON.stringify(r.body))
r = await call('POST', '/api/env-manager/envs/my-dev', { components: [{ key: 'business', webPassword: '' }, { key: 'admin' }, { key: 'server', host: '10.0.0.53', port: 2222 }, { key: 'business-2' }, { key: 'console', hostKey: '' }] })
env = r.body.result.env
assert.deepEqual(env.components.map((c) => c.key), ['business', 'admin', 'server', 'business-2', 'console'], 'components follow the submitted order')
assert.equal(env.components[4].hostKey, undefined, "hostKey '' clears the link")
const byKey = Object.fromEntries(env.components.map((c) => [c.key, c]))
assert.equal(byKey.business.web.passwordSource, 'none', 'cleared password stays empty')
assert.equal(byKey.admin.url, 'https://admin2.dev.example.com')
assert.equal(env.versionHistory.length, 1)
assert.deepEqual(creds.get('envmanager/my-dev').payload, { components: { admin: { webPassword: 'adminpw' }, 'business-2': { webPassword: 'bipw' } } })
r = await call('POST', '/api/env-manager/types/business', { required: { url: true, webPassword: true } }); assert.equal(r.status, 200)
r = await call('POST', '/api/env-manager/envs/my-dev', { id: 'other', name: '改名' }); assert.equal(r.body.result.env.id, 'my-dev', 'path id wins'); assert.equal(envsTable.get('other'), undefined)
r = await call('POST', '/api/env-manager/envs/my-dev', { components: [{ key: 'nope', url: 'https://x' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/component-not-found', 'unknown key in a whole-list save is a validation error')
r = await call('POST', '/api/env-manager/envs/my-dev', { components: [{ key: 'admin' }, { key: 'admin' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/duplicate-key')
r = await call('POST', '/api/env-manager/envs/ghost', { name: 'g' }); assert.equal(r.status, 200, 'POST /envs/:id creates when missing'); assert.equal(r.body.result.created, true)
console.log('✓ POST /envs/:id updates (history, carry/clear passwords, auto keys)')

// tools: env_save + env_component_set / env_component_remove
let out = JSON.parse(await run('env_save', { id: 'test', name: '测试环境', version: 'v1.0' }))
assert.equal(out.created, true); assert.deepEqual(out.saved.components, []); assert.equal(out.types.length, 6)
out = JSON.parse(await run('env_component_set', { id: 'test', type: 'admin', url: 'https://admin.test.example.com', webPassword: 'tpw' }))
assert.deepEqual(out.env.components.map((c) => c.key), ['admin']); assert.equal(out.types.length, 6)
out = JSON.parse(await run('env_component_set', { id: 'test', type: 'business', url: 'https://test.example.com', webPassword: 'bpw' }))
assert.deepEqual(out.env.components.map((c) => c.key), ['admin', 'business'])
out = JSON.parse(await run('env_component_set', { id: 'test', key: 'business', backendPassword: 'bp', webUsername: 'biz' }))
assert.equal(out.env.components[1].web.username, 'biz'); assert.equal(out.env.components[1].web.passwordSource, 'custom'); assert.equal(out.env.components[1].backend.passwordSource, 'custom')
out = JSON.parse(await run('env_component_set', { id: 'test', type: 'server', host: 'dns.test.example.com', port: 53, service: 'DNS' }))
assert.deepEqual(out.env.components.map((c) => c.key), ['admin', 'business', 'server']); assert.equal(out.env.components[2].account.username, 'root')
out = JSON.parse(await run('env_component_set', { id: 'test', type: 'bastion', host: '10.1.1.1' }))
assert.equal(out.env.components[3].typeLabel, '堡垒机'); assert.equal(out.env.components[3].category, 'server', 'extended type follows its category')
out = JSON.parse(await run('env_component_set', { id: 'test', key: 'business', hostKey: 'server' }))
assert.equal(out.env.components[1].host.summary, 'dns.test.example.com:53'); assert.equal(out.env.components[1].host.loginCommand, 'ssh root@dns.test.example.com -p 53'); assert.equal(out.env.components[2].links.length, 1)
out = JSON.parse(await run('env_component_set', { id: 'test', type: 'console', url: '10.1.1.1:8443', hostKey: '#4' }))
assert.equal(out.env.components[4].url, 'http://10.1.1.1:8443'); assert.equal(out.env.components[4].hostKey, 'bastion', '#序号 refers to the nth component of the saved list')
out = JSON.parse(await run('env_component_set', { id: 'test', type: 'admin', url: '1.1.1.1:31943', hostKey: 'bastion', webPassword: 'a2pw' }))
assert.equal(out.env.components[5].url, 'http://1.1.1.1:31943'); assert.equal(out.env.components[5].host.summary, '10.1.1.1')
await assert.rejects(run('env_component_set', { id: 'test', key: 'business', hostKey: 'admin' }), (e) => e.code === 'env/invalid-host-link')
out = JSON.parse(await run('env_component_set', { id: 'test', key: 'business', type: 'tenant' }))
assert.deepEqual(out.env.components.map((c) => c.key), ['admin', 'tenant', 'server', 'bastion', 'console', 'admin-2'], 'auto key follows the new type')
assert.equal(out.env.components[1].url, 'https://test.example.com'); assert.equal(out.env.components[1].web.username, 'biz'), 'same-category type change keeps fields'
assert.equal(out.env.components[1].hostKey, 'server', 'same-category type change keeps the host link')
await assert.rejects(run('env_component_set', { id: 'test', key: 'nope', url: 'https://x' }), (e) => e.code === 'env/component-not-found' && e.status === 404)
await assert.rejects(run('env_component_set', { id: 'test', key: 'admin', type: 'server' }), (e) => e.code === 'env/missing-field', 'changing a web component into a server requires a host')
await assert.rejects(run('env_component_set', { id: 'missing-env', type: 'admin' }), (e) => e.code === 'env/not-found')
out = JSON.parse(await run('env_component_remove', { id: 'test', key: 'server' }))
assert.deepEqual(out.env.components.map((c) => c.key), ['admin', 'tenant', 'bastion', 'console', 'admin-2'])
assert.equal(out.env.components[1].hostKey, undefined, 'removing a host drops the links that pointed at it')
assert.equal(out.env.components[3].hostKey, 'bastion', 'links to other hosts survive')
assert.equal(creds.get('envmanager/test').payload.components.server, undefined)
await assert.rejects(run('env_component_remove', { id: 'test', key: 'server' }), (e) => e.code === 'env/component-not-found')
assert.deepEqual(creds.get('envmanager/test').payload, { components: { admin: { webPassword: 'tpw' }, tenant: { webPassword: 'bpw', backendPassword: 'bp' }, 'admin-2': { webPassword: 'a2pw' } } }, 'passwords follow the renamed component; removed server secrets are gone')
console.log('✓ tools env_save / env_component_set / env_component_remove')

// tools: env_list / env_get / env_open + masking
out = JSON.parse(await run('env_list', {}))
assert.deepEqual(out.envs.map((e) => e.id), ['test', 'my-dev', 'bare', 'ghost'], 'sorted by name (zh-CN) then id')
assert.equal(out.settings.webUsername, 'admin'); assert.equal(out.types.length, 6)
out = JSON.parse(await run('env_get', { id: 'test' }))
assert.equal(out.env.components[0].web.hasPassword, true); assert.equal(JSON.stringify(out).includes('tpw'), false)
out = JSON.parse(await run('env_get', { id: 'test', revealSecrets: true }))
assert.equal(out.env.components[0].web.password, 'tpw'); assert.equal(out.env.components[1].web.password, 'bpw'); assert.equal(out.env.components[1].backend.password, 'bp'); assert.equal(out.env.components[2].typeLabel, '堡垒机'); assert.equal(out.env.components[2].account.password, undefined, 'bastion (server category) has no password set')
await assert.rejects(run('env_get', { id: 'nope' }), (e) => e.code === 'env/not-found')
out = await run('env_open', { id: 'my-dev' })
assert.match(out, /my-dev/); assert.match(out, /\[https:\/\/bi\.dev\.example\.com\](\(https:\/\/bi\.dev\.example\.com\))/); assert.match(out, /报表服务/); assert.match(out, /10\.0\.0\.53:2222/); assert.match(out, /ssh root@10\.0\.0\.53 -p 2222/)
assert.match(out, /\[http:\/\/dev\.example\.com:31943\]/); assert.match(out, /所在主机：10\.0\.0\.53:2222/, 'linked web component prints its host')
assert.match(out, /\[http:\/\/192\.168\.1\.53:8443\/\]/, 'Web 控制台 component prints its url')
out = await run('env_open', { id: 'my-dev', component: 'admin' })
assert.match(out, /admin2\.dev\.example\.com/); assert.doesNotMatch(out, /bi\.dev\.example\.com/)
out = await run('env_open', { id: 'my-dev', component: 'business' })
assert.match(out, /所在主机：10\.0\.0\.53:2222/); assert.match(out, /ssh root@10\.0\.0\.53 -p 2222/); assert.doesNotMatch(out, /admin2\.dev\.example\.com/)
out = await run('env_open', { id: 'my-dev', component: 'server' })
assert.match(out, /ssh root@10\.0\.0\.53 -p 2222/); assert.doesNotMatch(out, /admin2\.dev\.example\.com/)
await assert.rejects(run('env_open', { id: 'my-dev', component: 'nope' }), (e) => e.code === 'env/component-not-found')
const masked = tools.get('env_component_set').presentCall({ id: 'test', type: 'admin', webPassword: 'tpw', backendPassword: 'bp', url: 'https://x' })
assert.equal(masked.rawInput.webPassword, '***'); assert.equal(masked.rawInput.backendPassword, '***'); assert.equal(masked.rawInput.url, 'https://x')
assert.equal(tools.get('env_settings').presentCall({ backendPassword: 'be-default' }).rawInput.backendPassword, '***')
console.log('✓ tools env_list / env_get / env_open + masking')

// tools: env_settings — defaults are configurable
out = JSON.parse(await run('env_settings', {}))
assert.deepEqual(out.settings, { webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root', hasDefaultBackendPassword: false, hasDefaultServerPassword: false })
out = JSON.parse(await run('env_settings', { backendUsername: 'svc', backendPassword: 'be-default', serverPassword: 'sp-default' }))
assert.deepEqual(out.settings, { webUsername: 'admin', backendUsername: 'svc', serverUsername: 'root', hasDefaultBackendPassword: true, hasDefaultServerPassword: true })
assert.deepEqual(creds.get('envmanager/defaults'), { kind: 'grant', payload: { backendPassword: 'be-default', serverPassword: 'sp-default' } })
r = await call('GET', '/api/env-manager/envs/test/secrets'); assert.equal(r.body.result.accounts.admin.backend.password, 'be-default'); assert.equal(r.body.result.accounts.admin.backend.passwordSource, 'config')
r = await call('GET', '/api/env-manager/settings'); assert.equal(r.body.result.settings.backendUsername, 'svc')
r = await call('POST', '/api/env-manager/settings', { webUsername: '' }); assert.equal(r.body.result.settings.webUsername, 'admin', 'empty username restores builtin default')
r = await call('POST', '/api/env-manager/settings', { serverPassword: '' }); assert.equal(r.body.result.settings.hasDefaultServerPassword, false)
assert.deepEqual(creds.get('envmanager/defaults').payload, { backendPassword: 'be-default' })
r = await call('POST', '/api/env-manager/settings', { backendPassword: '' }); assert.equal(r.body.result.settings.hasDefaultBackendPassword, false)
assert.equal(creds.get('envmanager/defaults'), undefined)
r = await call('GET', '/api/env-manager/envs/test/secrets'); assert.equal(r.body.result.accounts.admin.backend.passwordSource, 'none', 'without default, backend password is unset')
out = JSON.parse(await run('env_settings', { serverUsername: 'ops' })); assert.equal(out.settings.serverUsername, 'ops')
out = JSON.parse(await run('env_settings', {})); assert.equal(out.settings.serverUsername, 'ops')
// 界面开关（DSH 设置 → 环境管理）：持久化；默认全部显示入口、密码不直接显示明文
const flags = (s) => ({ showSidebar: s.showSidebar, showHeaderButton: s.showHeaderButton, revealPasswords: s.revealPasswords, backendUsername: s.backendUsername })
r = await call('GET', '/api/env-manager/settings'); assert.deepEqual(flags(r.body.result.settings), { showSidebar: true, showHeaderButton: true, revealPasswords: false, backendUsername: 'svc' }, 'flags returned alongside the account settings')
r = await call('POST', '/api/env-manager/settings', { revealPasswords: true, showSidebar: false })
assert.deepEqual(flags(r.body.result.settings), { showSidebar: false, showHeaderButton: true, revealPasswords: true, backendUsername: 'svc' })
r = await call('GET', '/api/env-manager/settings'); assert.deepEqual(flags(r.body.result.settings), { showSidebar: false, showHeaderButton: true, revealPasswords: true, backendUsername: 'svc' }, 'flags persist')
r = await call('POST', '/api/env-manager/settings', { showSidebar: true }); assert.equal(r.body.result.settings.showSidebar, true, 'an omitted flag keeps its value, a submitted flag is applied')
r = await call('GET', '/api/env-manager/settings'); assert.equal(r.body.result.settings.revealPasswords, true)
r = await call('POST', '/api/env-manager/settings', { showHeaderButton: 'yes' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-input'); assert.match(r.body.error, /必须是开关值/)
out = JSON.parse(await run('env_settings', {})); assert.equal('showSidebar' in out.settings, false, 'tool output carries the account settings only'); assert.equal('revealPasswords' in out.settings, false)
out = JSON.parse(await run('env_list', {})); assert.equal('revealPasswords' in out.settings, false, 'env_list output carries no UI switches')
r = await call('POST', '/api/env-manager/settings', { revealPasswords: false }); assert.deepEqual(flags(r.body.result.settings), { showSidebar: true, showHeaderButton: true, revealPasswords: false, backendUsername: 'svc' })
console.log('✓ env_settings / /settings')

// type management: edit builtins (label + required), add / delete custom types, protection rules
r = await call('POST', '/api/env-manager/types/bastion', { label: '堡垒机（跳板）', required: { port: true } }); assert.equal(r.status, 200, JSON.stringify(r.body))
let types = r.body.result.types
assert.equal(types.find((t) => t.key === 'bastion').label, '堡垒机（跳板）'); assert.deepEqual(types.find((t) => t.key === 'bastion').required, { port: true, host: true })
assert.deepEqual(typesTable.get('bastion'), { key: 'bastion', label: '堡垒机（跳板）', category: 'server', required: { port: true, host: true } }, 'custom type row persisted')
r = await call('POST', '/api/env-manager/types/db', { label: '数据库', category: 'server', required: { service: true } }); assert.equal(r.status, 200, JSON.stringify(r.body))
types = r.body.result.types
assert.deepEqual(types.map((t) => t.key), ['server', 'admin', 'business', 'tenant', 'console', 'bastion', 'db'])
assert.deepEqual(types.find((t) => t.key === 'db'), { key: 'db', label: '数据库', category: 'server', builtin: false, required: { service: true, host: true } })
r = await call('POST', '/api/env-manager/types/admin', { label: '管理后台' }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.result.types.find((t) => t.key === 'admin').label, '管理后台')
assert.deepEqual(typesTable.get('admin'), { key: 'admin', label: '管理后台', category: 'web', required: { url: true, webPassword: true } }, 'builtin row keeps its default required flags when only the label changes')
r = await call('POST', '/api/env-manager/types/admin', { label: '后台', category: 'server' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-type', 'category immutable')
assert.equal(typesTable.get('admin').label, '管理后台', 'refused update leaves the row untouched')
r = await call('POST', '/api/env-manager/types/admin', { label: '' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-type')
r = await call('POST', '/api/env-manager/types/Bad Key', { label: 'x' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-type')
r = await call('POST', '/api/env-manager/types/new1', { label: '新类型', category: 'db' }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/invalid-type')
r = await call('DELETE', '/api/env-manager/types/admin'); assert.equal(r.status, 409); assert.equal(r.body.code, 'env/type-in-use', 'former builtins are ordinary types; admin is in use')
r = await call('DELETE', '/api/env-manager/types/bastion'); assert.equal(r.status, 409); assert.equal(r.body.code, 'env/type-in-use'); assert.match(r.body.error, /test/)
r = await call('DELETE', '/api/env-manager/types/nope'); assert.equal(r.status, 404); assert.equal(r.body.code, 'env/unknown-type')
r = await call('DELETE', '/api/env-manager/types/db'); assert.equal(r.status, 200); assert.equal(r.body.result.types.length, 6); assert.equal(typesTable.get('db'), undefined)
r = await call('GET', '/api/env-manager/types'); assert.equal(r.body.result.types.find((t) => t.key === 'admin').label, '管理后台', 'builtin label edit persisted even though the category change was refused')
// relaxed builtin: tenant without url / password once its required flags are off
r = await call('POST', '/api/env-manager/types/tenant', { label: '租户面', required: { url: false, webUsername: false, webPassword: false } }); assert.equal(r.status, 200)
r = await call('POST', '/api/env-manager/envs', { id: 'relaxed', name: '宽松', components: [{ type: 'tenant' }] }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(r.body.result.env.components.map((c) => [c.key, c.url]), [['tenant', undefined]])
r = await call('POST', '/api/env-manager/types/tenant', { label: '租户面', required: { url: true, webPassword: true } }); assert.equal(r.status, 200)
r = await call('POST', '/api/env-manager/envs', { id: 'strict', name: '严格', components: [{ type: 'tenant' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/missing-field')
// tools
out = JSON.parse(await run('env_types', {})); assert.equal(out.types.length, 6); assert.deepEqual(out.types.find((t) => t.key === 'bastion').required, { port: true, host: true })
out = JSON.parse(await run('env_type_set', { key: 'report', label: '报表', category: 'web', requireUrl: true, requireBackendPassword: true }))
assert.deepEqual(out.types.find((t) => t.key === 'report'), { key: 'report', label: '报表', category: 'web', builtin: false, required: { url: true, webPassword: true, backendPassword: true } }, 'new web types start from the category defaults (url + web account) plus the explicit flags')
out = JSON.parse(await run('env_type_set', { key: 'bastion', requirePort: false, requireService: true }))
assert.deepEqual(out.types.find((t) => t.key === 'bastion').required, { service: true, host: true }, 'flat requireXxx flags merge over the stored set')
await assert.rejects(run('env_component_set', { id: 'bare', type: 'report' }), (e) => e.code === 'env/missing-field' && /报表.*地址/.test(e.message), 'custom web type enforces its url flag')
out = JSON.parse(await run('env_component_set', { id: 'bare', type: 'report', url: 'https://r.example.com', webPassword: 'rpw', backendPassword: 'rbp' }))
assert.deepEqual(out.env.components.map((c) => [c.key, c.typeLabel]), [['report', '报表']])
await assert.rejects(run('env_component_set', { id: 'bare', type: 'bastion', host: '10.1.1.1' }), (e) => e.code === 'env/missing-field' && /堡垒机（跳板）.*服务说明/.test(e.message), 'custom server type enforces its service flag')
await assert.rejects(run('env_type_delete', { key: 'report' }), (e) => e.code === 'env/type-in-use' && e.status === 409)
await assert.rejects(run('env_type_delete', { key: 'server' }), (e) => e.code === 'env/type-in-use' && e.status === 409, 'builtin 主机 is deletable, but other envs still use it')
out = JSON.parse(await run('env_component_remove', { id: 'bare', key: 'report' }))
out = JSON.parse(await run('env_type_delete', { key: 'report' })); assert.equal(out.types.some((t) => t.key === 'report'), false)
await assert.rejects(run('env_component_set', { id: 'bare', type: 'report', url: 'https://r' }), (e) => e.code === 'env/unknown-type', 'deleted type is gone')
assert.equal(typesTable.get('report'), undefined)
r = await call('POST', '/api/env-manager/types/admin', { label: '管理面' }); assert.equal(r.status, 200); assert.equal(r.body.result.types.find((t) => t.key === 'admin').label, '管理面', 'builtin label restored for the /env assertions below')
console.log('✓ type management (routes + tools, builtin / in-use protection, required flags)')

// legacy records (v2 planes, v3 server) migrate on read and normalize on write
envsTable.put('legacy', { id: 'legacy', name: '旧环境', version: 'v2', businessUrl: 'https://old.example.com', adminUrl: 'https://admin.old.example.com', loginUsername: 'legacyuser', tags: ['old'], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', history: [] })
creds.set('envmanager/legacy', { kind: 'grant', payload: { loginPassword: 'legacy1', adminPassword: 'legacy2' } })
r = await call('GET', '/api/env-manager/envs/legacy'); assert.equal(r.status, 200)
env = r.body.result.env
assert.deepEqual(env.components.map((c) => [c.key, c.type, c.url]), [['business', 'business', 'https://old.example.com'], ['admin', 'admin', 'https://admin.old.example.com']])
assert.equal(env.components[0].web.username, 'legacyuser'); assert.equal(env.components[0].web.passwordSource, 'custom')
r = await call('GET', '/api/env-manager/envs/legacy/secrets')
assert.equal(r.body.result.accounts.business.web.password, 'legacy1'); assert.equal(r.body.result.accounts.admin.web.password, 'legacy2')
r = await call('POST', '/api/env-manager/envs/legacy', { note: 'migrated' }); assert.equal(r.status, 200)
assert.ok(Array.isArray(envsTable.get('legacy').components)); assert.equal(envsTable.get('legacy').businessUrl, undefined)
assert.deepEqual(creds.get('envmanager/legacy').payload, { components: { business: { webPassword: 'legacy1' }, admin: { webPassword: 'legacy2' } } })
envsTable.put('dns', { id: 'dns', name: 'DNS', version: 'v9', kind: 'server', host: '192.168.1.53', access: 'web', consoleUrl: 'https://192.168.1.53:8443/', service: 'DNS', serverUsername: 'ops', tags: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', history: [] })
creds.set('envmanager/dns', { kind: 'grant', payload: { web: {}, backend: {}, server: { password: 'rootpw' } } })
r = await call('GET', '/api/env-manager/envs/dns')
env = r.body.result.env
assert.deepEqual(env.components.map((c) => [c.key, c.type, c.category === 'server' ? c.host : c.url, c.service, c.hostKey]), [['server', 'server', '192.168.1.53', 'DNS', undefined], ['console', 'console', 'https://192.168.1.53:8443/', undefined, 'server']], 'legacy consoleUrl becomes a Web 控制台 component linked to its host')
assert.equal(env.components[0].account.username, 'ops'); assert.equal(env.components[0].account.passwordSource, 'custom')
r = await call('GET', '/api/env-manager/envs/dns/secrets'); assert.equal(r.body.result.accounts.server.server.password, 'rootpw')
r = await call('POST', '/api/env-manager/envs/dns', { note: 'migrated' }); assert.equal(r.status, 200)
assert.equal(envsTable.get('dns').components[0].consoleUrl, undefined); assert.equal(envsTable.get('dns').components[0].access, undefined, 'legacy access field is dropped'); assert.equal(envsTable.get('dns').components[1].type, 'console')
envsTable.put('broken', { id: 'broken' })
const originalWarn = console.warn
console.warn = () => {}
out = JSON.parse(await run('env_list', {}))
assert.equal(out.envs.some((e) => e.id === 'broken'), false, 'unparseable records are skipped')
console.log('✓ legacy record migration (v2 planes, v3 server), broken record skipped')

// /env command
const envCommand = commands.get('env')
assert.equal(envCommand.name, 'env')
let cmd = await envCommand.handler({ rawInput: '' })
console.warn = originalWarn
assert.equal(cmd.kind, 'success'); assert.match(cmd.text, /环境列表（\d+）/); assert.match(cmd.text, /默认账号：Web admin，后端 svc，主机 ops/)
assert.match(cmd.text, /- my-dev  改名  \[v1\.1\.0\]/); assert.match(cmd.text, /业务面 http:\/\/dev\.example\.com:31943 ｜ 管理面 https:\/\/admin2\.dev\.example\.com ｜ 主机 10\.0\.0\.53:2222 ｜ 业务面 https:\/\/bi\.dev\.example\.com ｜ Web 控制台 http:\/\/192\.168\.1\.53:8443\//)
assert.match(cmd.text, /- dns  DNS  \[v9\]\n    主机 192\.168\.1\.53 ｜ Web 控制台 https:\/\/192\.168\.1\.53:8443\//); assert.match(cmd.text, /- bare  空环境\n    （尚无内容）/)
cmd = await envCommand.handler({ rawInput: 'test' })
assert.equal(cmd.kind, 'success'); assert.match(cmd.text, /^test  测试环境  版本 v1\.0/)
assert.match(cmd.text, /\[admin\] 管理面\n     地址：https:\/\/admin\.test\.example\.com\n     Web 账号：admin（默认）  密码：••••••••（自定义）\n     后端账号：svc（默认）  密码：未设置/)
assert.match(cmd.text, /\[bastion\] 堡垒机/); assert.doesNotMatch(cmd.text, /tpw/)
cmd = await envCommand.handler({ rawInput: 'test --reveal' })
assert.match(cmd.text, /密码：tpw（自定义）/); assert.match(cmd.text, /密码：bp（自定义）/); assert.doesNotMatch(cmd.text, /••••••••（自定义）/)
cmd = await envCommand.handler({ rawInput: 'dns --reveal' })
assert.match(cmd.text, /系统账号：ops  密码：rootpw（自定义）/); assert.match(cmd.text, /登录命令：ssh ops@192\.168\.1\.53/)
cmd = await envCommand.handler({ rawInput: 'nope' })
assert.equal(cmd.kind, 'error'); assert.match(cmd.text, /nope/)
console.log('✓ /env command (list / detail / --reveal / error)')

// DELETE removes record + credentials
assert.ok(creds.get('envmanager/test'))
r = await call('DELETE', '/api/env-manager/envs/test'); assert.equal(r.status, 200); assert.deepEqual(r.body.result, { id: 'test' })
assert.equal(envsTable.get('test'), undefined); assert.equal(creds.get('envmanager/test'), undefined)
r = await call('DELETE', '/api/env-manager/envs/test'); assert.equal(r.status, 404); assert.equal(r.body.code, 'env/not-found')
out = JSON.parse(await run('env_delete', { id: 'bare' })); assert.deepEqual(out, { deleted: 'bare' })
console.log('✓ DELETE /envs/:id removes record + credentials')

// ---- connectivity (local HTTP server stands in for a reachable Web app / open port) ----
{
  const http = await import('node:http')
  const srv = http.createServer((req, res) => { res.writeHead(req.url === '/err' ? 502 : 200); res.end('ok') })
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const port = srv.address().port
  envsTable.put('probe', { id: 'probe', name: '探测', version: '', tags: [], createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z', history: [], components: [
    { key: 'business', type: 'business', url: `http://127.0.0.1:${port}/ok` },
    { key: 'console', type: 'console', url: `http://127.0.0.1:${port}/err` },
    { key: 'server', type: 'server', host: '127.0.0.1', port },
    { key: 'tenant', type: 'tenant' },
    { key: 'legacy', type: 'business', name: '旧系统', url: `https://127.0.0.1:${port}/ok` },
  ] })
  r = await call('POST', '/api/env-manager/envs/probe/check')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const check = r.body.result
  assert.equal(check.id, 'probe'); assert.ok(Date.now() - Date.parse(check.checkedAt) < 10000, 'checkedAt is now')
  assert.deepEqual(check.results.map((x) => [x.key, x.state, x.status, x.target]), [
    ['business', 'ok', 200, `http://127.0.0.1:${port}/ok`],
    ['console', 'error', 502, `http://127.0.0.1:${port}/err`],
    ['server', 'ok', undefined, `127.0.0.1:${port}`],
    ['tenant', 'skip', undefined, undefined],
    ['legacy', 'warn', 200, `https://127.0.0.1:${port}/ok`],
  ])
  assert.ok(check.results.slice(0, 3).every((x) => typeof x.ms === 'number'), 'latency recorded')
  assert.deepEqual(check.summary, { ok: 2, warn: 1, error: 1, fail: 0, skip: 1 }, 'every state is counted, including zeros')
  assert.equal(check.results[4].message, '该地址提供的是 HTTP 服务，应使用 http:// 而不是 https://', 'https:// pointing at an HTTP port is reported, not failed')
  r = await call('POST', '/api/env-manager/envs/nope/check'); assert.equal(r.status, 404); assert.equal(r.body.code, 'env/not-found')
  r = await call('POST', '/api/env-manager/check')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body.result.checks.map((x) => x.id).sort(), ['dns', 'ghost', 'legacy', 'my-dev', 'probe', 'relaxed'], 'all envs checked in one call')
  const text = await run('env_check', { id: 'probe' })
  assert.match(text, /^探测（probe）  可达，有服务报错  \d{2}:\d{2}:\d{2}\n/)
  assert.match(text, new RegExp(`业务面  http://127\\.0\\.0\\.1:${port}/ok   HTTP 200 · \\d+ ms`))
  assert.match(text, new RegExp(`Web 控制台  http://127\\.0\\.0\\.1:${port}/err   HTTP 502 · \\d+ ms（服务返回错误）`))
  assert.match(text, /主机  127\.0\.0\.1:\d+   SSH 端口可连 · \d+ ms/)
  assert.match(text, /租户面  —   未配置地址/)
  assert.match(text, new RegExp(`业务面「旧系统」  https://127\\.0\\.0\\.1:${port}/ok   HTTP 200 · \\d+ ms（该地址提供的是 HTTP 服务，应使用 http:// 而不是 https://）`))
  assert.equal(typeof await run('env_check', {}), 'string', 'env_check without id checks every env')
  assert.deepEqual(JSON.parse(JSON.stringify(tools.get('env_check').presentCall({ id: 'probe' }))).title, '测试环境连通性 probe')
  await new Promise((resolve) => srv.close(resolve))
}
console.log('✓ connectivity: POST /envs/:id/check, POST /check, env_check tool')

// builtin 主机: deletable once unused (tombstone row), restorable
for (const id of ['my-dev', 'ghost', 'legacy', 'dns', 'relaxed', 'probe']) { r = await call('DELETE', `/api/env-manager/envs/${id}`); assert.equal(r.status, 200, id) }
r = await call('DELETE', '/api/env-manager/types/server'); assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.result.types.some((t) => t.key === 'server'), false)
assert.deepEqual(r.body.result.deleted, [{ key: 'server', label: '主机', category: 'server' }])
assert.equal(typesTable.get('server').deleted, true, 'tombstone row')
r = await call('POST', '/api/env-manager/envs', { id: 'x', name: 'X', components: [{ type: 'server', host: 'h' }] }); assert.equal(r.status, 400); assert.equal(r.body.code, 'env/unknown-type', 'deleted builtin is gone')
r = await call('POST', '/api/env-manager/envs', { id: 'nohost', name: '无主机' }); assert.equal(r.status, 200); assert.deepEqual(r.body.result.env.components, [], 'new env starts empty when no host type exists'); r = await call('DELETE', '/api/env-manager/envs/nohost'); assert.equal(r.status, 200)
await assert.rejects(run('env_type_restore', { key: 'db' }), (e) => e.code === 'env/invalid-type')
r = await call('POST', '/api/env-manager/types/server/restore'); assert.equal(r.status, 200, JSON.stringify(r.body))
assert.equal(r.body.result.types.find((t) => t.key === 'server').builtin, true); assert.deepEqual(r.body.result.deleted, [])
assert.equal(typesTable.get('server'), undefined, 'restore removes the tombstone row')
out = JSON.parse(await run('env_type_restore', { key: 'server' })); assert.deepEqual(out.deleted, [], 'restore is idempotent')
assert.deepEqual(out.types.map((t) => t.key), ['server', 'admin', 'business', 'tenant', 'console', 'bastion'])
console.log('✓ builtin 主机 delete (tombstone) / restore')

console.log('\nALL INTEGRATION TESTS PASSED')

// Unit tests for the pure logic of index.js (run with stubs in place).
import assert from 'node:assert/strict'
import {
  slugifyId, compact, computeNextEnv, computeSecretsPatch, normalizeSecrets, resolveAccounts, viewOf, accountsOf,
  envSchema, settingsSchema, EnvError, envDomain, API_PREFIX, DEFAULT_SETTINGS,
  envKind, normalizeHost, resolveServerAccount, serverLoginCommand, ENV_KINDS, SERVER_ACCESS_LABELS,
} from '../index.js'

const NOW = '2026-12-01T07:00:00.000Z'
const base = () => ({
  id: 'dev', name: '开发环境', version: 'v1.0.0',
  businessUrl: 'https://dev.example.com/', adminUrl: 'https://admin.dev.example.com/',
  note: '', tags: ['dev'], createdAt: NOW, updatedAt: NOW, history: [],
})
const code = (expected) => (e) => e instanceof EnvError && e.code === expected

// slugifyId
assert.equal(slugifyId('My Test Env'), 'my-test-env')
assert.equal(slugifyId('prod_1'), 'prod-1')
assert.throws(() => slugifyId('  预发 '), code('env/invalid-id'))
assert.throws(() => slugifyId('1abc'), code('env/invalid-id'))
assert.throws(() => slugifyId('!!!'), code('env/invalid-id'))
assert.throws(() => slugifyId(''), code('env/invalid-id'))
console.log('✓ slugifyId')

// compact
assert.deepEqual(compact({ a: 1, b: undefined, c: null }), { a: 1, c: null })
console.log('✓ compact')

// computeNextEnv — create (business + admin required; passwords never in the record)
const created = computeNextEnv(null, {
  id: 'My Test', name: '测试环境', businessUrl: 'https://test.example.com', adminUrl: 'https://admin.test.example.com',
  adminWebPassword: 'p', businessBackendUsername: 'svc', tags: 'a, b',
}, NOW)
assert.equal(created.id, 'my-test')
assert.equal(created.name, '测试环境')
assert.equal(created.version, '')
assert.deepEqual(created.tags, ['a', 'b'])
assert.equal(created.history.length, 0)
assert.equal(created.adminWebPassword, undefined, 'password never lands in the env record')
assert.equal(JSON.stringify(created).includes('"p"'), false)
assert.equal(created.businessBackendUsername, 'svc')
assert.equal(created.businessWebUsername, undefined, 'unset usernames are omitted (resolved from defaults at read time)')
assert.equal(created.tenantWebUsername, undefined)
assert.equal(created.createdAt, NOW)
assert.equal(created.kind, 'web', 'kind defaults to web')
envSchema.parse(created)
assert.throws(() => computeNextEnv(null, { id: 'x', name: 'X', businessUrl: 'https://b.example.com' }), code('env/missing-field'), 'adminUrl required on create')
assert.throws(() => computeNextEnv(null, { id: 'x', name: 'X', kind: 'db' }), code('env/invalid-kind'))
console.log('✓ computeNextEnv create')

// computeNextEnv — server kind
const server = computeNextEnv(null, { id: 'dns', name: 'DNS 服务器', kind: 'Server', host: '192.168.1.53', service: 'DNS / DHCP', serverPassword: 'pw' }, NOW)
assert.equal(server.kind, 'server'); assert.equal(server.host, '192.168.1.53'); assert.equal(server.access, 'ssh', 'ssh by default')
assert.equal(server.port, undefined); assert.equal(server.service, 'DNS / DHCP'); assert.equal(server.serverUsername, undefined)
assert.equal(server.businessUrl, undefined); assert.equal(server.serverPassword, undefined, 'password never lands in the record')
envSchema.parse(server)
assert.equal(envKind(server), 'server'); assert.equal(envKind({ ...base() }), 'web', 'legacy records are web kind'); assert.equal(envKind(undefined), 'web')
const server2 = computeNextEnv(server, { host: 'dns.example.com:2222', access: 'rdp', port: 3390, serverUsername: 'ops' }, NOW)
assert.equal(server2.host, 'dns.example.com'); assert.equal(server2.port, 3390, 'explicit port wins over host:port'); assert.equal(server2.access, 'rdp'); assert.equal(server2.serverUsername, 'ops')
assert.equal(server2.service, 'DNS / DHCP', 'omitted field kept')
const server3 = computeNextEnv(null, { id: 'web-console', name: 'X', kind: 'server', host: '10.0.0.5', consoleUrl: 'https://10.0.0.5:8443/' }, NOW)
assert.equal(server3.access, 'web', 'web when consoleUrl given'); assert.equal(server3.consoleUrl, 'https://10.0.0.5:8443/')
const server4 = computeNextEnv(server, { host: '[::1]:22' }, NOW)
assert.equal(server4.host, '[::1]', 'IPv6 stored with brackets'); assert.equal(server4.port, 22)
assert.equal(serverLoginCommand(viewOf(server4, {})), 'ssh root@::1', 'default ssh port omitted; IPv6 brackets stripped')
assert.throws(() => computeNextEnv(null, { id: 'x', name: 'X', kind: 'server' }), code('env/missing-field'), 'host required')
assert.throws(() => computeNextEnv(null, { id: 'x', name: 'X', kind: 'server', host: 'http://1.2.3.4/' }), code('env/invalid-host'))
assert.throws(() => computeNextEnv(null, { id: 'x', name: 'X', kind: 'server', host: '1.2.3.4', port: 70000 }), code('env/invalid-port'))
assert.throws(() => computeNextEnv(null, { id: 'x', name: 'X', kind: 'server', host: '1.2.3.4', access: 'telnet' }), code('env/invalid-access'))
assert.throws(() => computeNextEnv(null, { id: 'x', name: 'X', kind: 'server', host: '1.2.3.4', consoleUrl: 'ftp://x' }), code('env/invalid-url'))
// kind switching
const switched = computeNextEnv(server, { kind: 'web', businessUrl: 'https://b', adminUrl: 'https://a', adminWebPassword: 'A' }, NOW)
assert.equal(switched.kind, 'web'); assert.equal(switched.host, undefined); assert.equal(switched.access, undefined); assert.equal(switched.businessUrl, 'https://b')
const switchedBack = computeNextEnv(switched, { kind: 'server', host: 'h1' }, NOW)
assert.equal(switchedBack.kind, 'server'); assert.equal(switchedBack.businessUrl, undefined); assert.equal(switchedBack.adminWebPassword, undefined)
console.log('✓ computeNextEnv server kind')

// normalizeHost
assert.deepEqual(normalizeHost('192.168.1.10'), { host: '192.168.1.10' })
assert.deepEqual(normalizeHost(' dns.example.com:53 '), { host: 'dns.example.com', port: 53 })
assert.deepEqual(normalizeHost('[fe80::1]:22'), { host: '[fe80::1]', port: 22 })
assert.throws(() => normalizeHost('https://1.2.3.4'), code('env/invalid-host'))
assert.throws(() => normalizeHost('1.2.3.4:0'), code('env/invalid-port'))
assert.throws(() => normalizeHost('host:notaport'), code('env/invalid-host'))
console.log('✓ normalizeHost')

// computeNextEnv — update keeps omitted, clears on '', records version history
const env = base()
const updated = computeNextEnv(env, { version: 'v1.1.0', changeNote: '升级', note: 'x', businessWebUsername: 'biz' }, NOW)
assert.equal(updated.version, 'v1.1.0')
assert.equal(updated.history.length, 1)
assert.equal(updated.history[0].version, 'v1.0.0')
assert.equal(updated.history[0].note, '升级')
assert.equal(updated.history[0].at, NOW)
assert.equal(updated.note, 'x')
assert.equal(updated.businessUrl, 'https://dev.example.com/', 'omitted field kept')
assert.equal(updated.businessWebUsername, 'biz')
assert.throws(() => computeNextEnv(env, { adminUrl: '' }), code('env/missing-field'), 'adminUrl cannot be cleared')
console.log('✓ computeNextEnv update')

// tenant fields follow tenantUrl
const withTenant = computeNextEnv({ ...env, tenantUrl: 'https://t.dev.example.com', tenantWebUsername: 'tw', tenantBackendUsername: 'tb' }, { name: 'n' }, NOW)
assert.equal(withTenant.tenantWebUsername, 'tw'); assert.equal(withTenant.tenantBackendUsername, 'tb')
const noTenant = computeNextEnv({ ...env, tenantUrl: 'https://t.dev.example.com', tenantWebUsername: 'tw', tenantBackendUsername: 'tb' }, { tenantUrl: '' }, NOW)
assert.equal(noTenant.tenantUrl, undefined); assert.equal(noTenant.tenantWebUsername, undefined); assert.equal(noTenant.tenantBackendUsername, undefined)
console.log('✓ tenant account fields dropped when tenant plane removed')

// legacy (v1) usernames migrate to per-plane Web usernames on next save
const legacy = { ...base(), loginUsername: 'devuser', adminUsername: 'root' }
const migrated = computeNextEnv(legacy, { name: 'n' }, NOW)
assert.equal(migrated.businessWebUsername, 'devuser'); assert.equal(migrated.adminWebUsername, 'root')
assert.equal(migrated.loginUsername, undefined); assert.equal(migrated.adminUsername, undefined)
const legacyTenant = computeNextEnv({ ...legacy, tenantUrl: 'https://t.dev.example.com' }, { name: 'n' }, NOW)
assert.equal(legacyTenant.tenantWebUsername, 'devuser', 'legacy login account also applied to tenant plane')
console.log('✓ legacy username migration')

// same version → no history entry
const same = computeNextEnv(env, { name: 'renamed' }, NOW)
assert.equal(same.history.length, 0)
assert.equal(same.name, 'renamed')
console.log('✓ no history when version unchanged')

// history capped at 50
let big = base()
for (let i = 0; i < 60; i++) big = computeNextEnv(big, { version: `v2.${i}.0` }, NOW)
assert.equal(big.history.length, 50)
assert.equal(big.history[0].version, 'v2.58.0', 'newest first')
console.log('✓ history cap 50, newest first')

// invalid input rejected
assert.throws(() => computeNextEnv(env, { businessUrl: 'javascript:alert(1)' }), code('env/invalid-url'))
assert.throws(() => computeNextEnv(env, { adminUrl: 'ftp://x' }), code('env/invalid-url'))
assert.throws(() => computeNextEnv(env, { name: '' }), code('env/missing-field'))
console.log('✓ validation errors')

// computeSecretsPatch — password rules
assert.throws(() => computeSecretsPatch(null, {}, created), code('env/admin-password-required'), 'create needs admin web password')
assert.throws(() => computeSecretsPatch(env, { adminWebPassword: '' }, env), code('env/admin-password-required'), 'admin web password cannot be cleared')
assert.deepEqual(computeSecretsPatch(null, { adminWebPassword: 'A' }, created), { 'web.admin': 'A' })
assert.deepEqual(
  computeSecretsPatch(env, { adminWebPassword: 'A', businessWebPassword: '', tenantWebPassword: 'T', tenantBackendPassword: '', adminBackendPassword: 'B' }, { ...env, tenantUrl: 'https://t' }),
  { 'web.admin': 'A', 'web.business': '', 'web.tenant': 'T', 'backend.tenant': '', 'backend.admin': 'B' },
)
assert.deepEqual(computeSecretsPatch(env, { tenantWebPassword: 'T', tenantBackendPassword: 'T2' }, env), {}, 'tenant patches dropped when tenant plane is absent')
assert.deepEqual(computeSecretsPatch(server, { serverPassword: 'S' }, server), { 'server.password': 'S' })
assert.deepEqual(computeSecretsPatch(server, { adminWebPassword: 'x', serverPassword: 'S' }, server), { 'server.password': 'S' }, 'web passwords ignored for server kind')
assert.deepEqual(computeSecretsPatch(server, { adminWebPassword: 'A' }, switched), { 'web.admin': 'A', 'server.password': '' }, 'server → web clears server password')
assert.deepEqual(computeSecretsPatch(env, { serverPassword: 'S' }, switchedBack), { 'server.password': 'S', 'web.admin': '', 'web.business': '', 'web.tenant': '', 'backend.admin': '', 'backend.business': '', 'backend.tenant': '' }, 'web → server clears all plane passwords')
assert.throws(() => computeSecretsPatch(server, { kind: 'web' }, switched), code('env/admin-password-required'), 'server → web requires admin web password')
assert.deepEqual(computeSecretsPatch(null, { serverPassword: '' }, server), { 'server.password': '' }, 'server password optional on create')
console.log('✓ computeSecretsPatch')

// normalizeSecrets — legacy mapping
assert.deepEqual(normalizeSecrets({ loginPassword: 'l', adminPassword: 'a' }), { web: { admin: 'a', business: 'l' }, backend: {}, server: {} })
assert.deepEqual(normalizeSecrets({ web: { admin: 'a', business: ' b ', tenant: '' }, backend: { admin: 'ba' }, server: { password: ' sp ' }, loginPassword: 'ignored' }), { web: { admin: 'a', business: 'b' }, backend: { admin: 'ba' }, server: { password: 'sp' } })
assert.deepEqual(normalizeSecrets(undefined), { web: {}, backend: {}, server: {} })
assert.deepEqual(normalizeSecrets('garbage'), { web: {}, backend: {}, server: {} })
console.log('✓ normalizeSecrets')

// resolveAccounts / viewOf — defaults, inheritance and sources
const secrets = { web: { admin: 'adminpw', business: 'bizpw' }, backend: { admin: 'beadmin' } }
const view = viewOf(env, secrets, { webUsername: 'admin', backendUsername: 'sopuser' }, {})
assert.deepEqual(view.planes.admin.web, { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' })
assert.deepEqual(view.planes.admin.backend, { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' })
assert.deepEqual(view.planes.business.web, { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' })
assert.deepEqual(view.planes.business.backend, { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' }, 'backend password falls back to admin web password')
assert.equal(view.planes.tenant, undefined, 'no tenant plane without url')
assert.equal(view.missingAdminPassword, false)
assert.equal(JSON.stringify(view).includes('adminpw'), false, 'no plaintext without reveal')
const revealed = viewOf(env, secrets, DEFAULT_SETTINGS, {}, true)
assert.equal(revealed.planes.business.backend.password, 'adminpw')
assert.deepEqual(accountsOf(revealed).backend.business, { username: 'sopuser', password: 'adminpw', source: 'admin' })
// custom usernames + config default backend password
const custom = viewOf({ ...env, adminWebUsername: 'root', businessBackendUsername: 'svc', tenantUrl: 'https://t' }, { web: {} }, DEFAULT_SETTINGS, { backendPassword: 'default-be' })
assert.equal(custom.planes.admin.web.username, 'root'); assert.equal(custom.planes.admin.web.usernameSource, 'custom')
assert.equal(custom.planes.business.backend.username, 'svc'); assert.equal(custom.planes.business.backend.passwordSource, 'config')
assert.equal(custom.planes.tenant.web.passwordSource, 'none'); assert.equal(custom.planes.tenant.web.hasPassword, false)
assert.equal(custom.planes.tenant.backend.passwordSource, 'config')
assert.equal(custom.missingAdminPassword, true, 'admin plane without web password is flagged')
// legacy env without admin plane
const legacyView = viewOf({ ...legacy, adminUrl: undefined }, { loginPassword: 'l' }, DEFAULT_SETTINGS, {})
assert.equal(legacyView.planes.admin, undefined); assert.equal(legacyView.missingAdminPassword, true)
assert.equal(legacyView.planes.business.web.username, 'devuser'); assert.equal(legacyView.planes.business.web.passwordSource, 'custom')
assert.deepEqual(resolveAccounts(legacy, {}, undefined, undefined).admin.web.username, 'root', 'legacy adminUsername applies to admin plane; settings optional')
console.log('✓ resolveAccounts / viewOf / accountsOf')

// server kind — resolveServerAccount / viewOf / accountsOf / serverLoginCommand
const serverView = viewOf(server, { server: { password: 'spw' } }, DEFAULT_SETTINGS, {})
assert.equal(serverView.kind, 'server'); assert.equal(serverView.kindLabel, '服务器'); assert.equal(serverView.planes, undefined); assert.equal(serverView.missingAdminPassword, undefined)
assert.deepEqual(serverView.server, {
  host: '192.168.1.53', access: 'ssh', accessLabel: 'SSH', service: 'DNS / DHCP',
  account: { username: 'root', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
})
assert.equal(JSON.stringify(serverView).includes('spw'), false, 'no plaintext without reveal')
const serverRevealed = viewOf(server, { server: { password: 'spw' } }, DEFAULT_SETTINGS, {}, true)
assert.deepEqual(accountsOf(serverRevealed), { server: { username: 'root', password: 'spw', source: 'custom' } })
const serverDefaults = viewOf({ ...server, serverUsername: 'ops' }, {}, { serverUsername: 'ansible' }, { serverPassword: 'dp' }, true)
assert.deepEqual(serverDefaults.server.account, { username: 'ops', usernameSource: 'custom', hasPassword: true, passwordSource: 'config', password: 'dp' })
assert.deepEqual(resolveServerAccount(server, {}, { serverUsername: 'ansible' }, {}).username, 'ansible')
assert.deepEqual(resolveServerAccount(server, {}, undefined, undefined), { username: 'root', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }, 'settings/defaults optional; server password does not inherit admin web password')
assert.deepEqual(serverLoginCommand(serverView), 'ssh root@192.168.1.53')
assert.deepEqual(serverLoginCommand(viewOf(server2, {})), 'mstsc /v:dns.example.com:3390')
assert.equal(serverLoginCommand(viewOf(server3, {})), 'https://10.0.0.5:8443/')
assert.equal(serverLoginCommand(viewOf({ ...server, port: 2222, access: 'other' }, {})), '')
assert.equal(serverLoginCommand(viewOf({ ...server, port: 22 }, {})), 'ssh root@192.168.1.53', 'default port omitted')
assert.deepEqual(normalizeHost('1.2.3.4:22'), { host: '1.2.3.4', port: 22 })
assert.throws(() => normalizeHost('host:notaport'), code('env/invalid-host'))
assert.deepEqual(Object.keys(SERVER_ACCESS_LABELS), ['ssh', 'rdp', 'web', 'other'])
assert.deepEqual(ENV_KINDS, ['web', 'server'])
console.log('✓ server kind view / accounts / login command')

// schema strictness: unknown keys rejected; domain shape
assert.throws(() => envSchema.parse({ ...env, bogus: 1 }))
assert.throws(() => settingsSchema.parse({ webUsername: '', backendUsername: 'x' }))
assert.equal(API_PREFIX, '/api/env-manager')
assert.equal(envDomain.name, 'envmanager')
assert.equal(envDomain.version, 3)
assert.deepEqual(envDomain.compatibleVersions, [1, 2])
assert.deepEqual(Object.keys(DEFAULT_SETTINGS), ['webUsername', 'backendUsername', 'serverUsername'])
assert.ok(envDomain.tables.envs.valueSchema && envDomain.tables.settings.valueSchema)
console.log('✓ schema/domain')

console.log('\nALL TESTS PASSED')

// Unit tests for the pure logic of index.js (v4 component model; run with stubs in place).
import assert from 'node:assert/strict'
import {
  slugifyId, compact, normalizeHost, computeComponents, migrateEnv, computeNextEnv, normalizeSecrets, computeNextSecrets,
  resolveAccounts, serverLoginCommand, viewOf, accountsOf, resolveTypes,
  envSchema, settingsSchema, EnvError, envDomain, API_PREFIX, DEFAULT_SETTINGS, BUILTIN_TYPES, DEFAULT_COMPONENT, Config,
} from '../index.js'

const NOW = '2026-12-01T07:00:00.000Z'
const code = (expected) => (e) => e instanceof EnvError && e.code === expected
const TYPES = [...BUILTIN_TYPES]

// slugifyId
assert.equal(slugifyId('My Test Env'), 'my-test-env')
assert.equal(slugifyId('prod_1'), 'prod-1')
assert.throws(() => slugifyId('  预发 '), code('env/invalid-id'))
assert.throws(() => slugifyId('1abc'), code('env/invalid-id'))
assert.throws(() => slugifyId(''), code('env/invalid-id'))
console.log('✓ slugifyId')

// compact
assert.deepEqual(compact({ a: 1, b: undefined, c: null }), { a: 1, c: null })
console.log('✓ compact')

// resolveTypes — builtin + extension registry
assert.deepEqual(TYPES.map((t) => t.key), ['admin', 'business', 'tenant', 'server'])
assert.deepEqual(TYPES.map((t) => t.category), ['web', 'web', 'web', 'server'])
const ext = resolveTypes([{ key: 'bastion', label: '堡垒机', category: 'server' }, { key: 'report', label: '报表' }, { key: '', label: '' }])
assert.equal(ext.length, 6)
assert.deepEqual(ext[4], { key: 'bastion', label: '堡垒机', category: 'server', builtin: false })
assert.equal(ext[5].category, 'web', 'category defaults to web')
assert.throws(() => resolveTypes([{ key: 'Bad Key', label: 'x' }]), code('env/invalid-type'))
assert.throws(() => resolveTypes([{ key: 'x' }]), code('env/invalid-type'), 'label required')
assert.throws(() => resolveTypes([{ key: 'x', label: 'x', category: 'db' }]), code('env/invalid-type'))
assert.throws(() => resolveTypes([{ key: 'admin', label: 'dup' }]), code('env/invalid-type'), 'builtin keys are reserved')
assert.throws(() => resolveTypes([{ key: 'a', label: 'a' }, { key: 'a', label: 'b' }]), code('env/invalid-type'), 'duplicate extension keys')
assert.deepEqual(resolveTypes(undefined), TYPES)
assert.deepEqual(resolveTypes('garbage'), TYPES)
console.log('✓ resolveTypes')

// normalizeHost
assert.deepEqual(normalizeHost('192.168.1.10'), { host: '192.168.1.10' })
assert.deepEqual(normalizeHost(' dns.example.com:53 '), { host: 'dns.example.com', port: 53 })
assert.deepEqual(normalizeHost('[fe80::1]:22'), { host: '[fe80::1]', port: 22 })
assert.deepEqual(normalizeHost('[::1]'), { host: '[::1]' })
assert.throws(() => normalizeHost('https://1.2.3.4'), code('env/invalid-host'))
assert.throws(() => normalizeHost('1.2.3.4:0'), code('env/invalid-port'))
assert.throws(() => normalizeHost('host:notaport'), code('env/invalid-host'))
assert.throws(() => normalizeHost(''), code('env/invalid-host'))
console.log('✓ normalizeHost')

// computeComponents — create (auto keys), no required fields for web types
const created = computeComponents([], [{ type: 'server', host: '192.168.1.53', service: 'DNS / DHCP' }, { type: 'admin' }, { type: 'business', url: 'https://b.example.com' }, { type: 'business' }])
assert.deepEqual(created.components.map((c) => c.key), ['server', 'admin', 'business', 'business-2'])
assert.deepEqual(created.components[0], { key: 'server', type: 'server', host: '192.168.1.53', access: 'ssh', service: 'DNS / DHCP' })
assert.deepEqual(created.components[1], { key: 'admin', type: 'admin' }, 'url optional for admin/business')
assert.equal(created.components[2].url, 'https://b.example.com')
assert.deepEqual(created.keyMap, {})
assert.deepEqual(created.inputKeys, ['server', 'admin', 'business', 'business-2'])
assert.equal(JSON.stringify(created.components).includes('webPassword'), false, 'passwords never land in the record')
// auto key avoids keys referenced later in the same input
const avoid = computeComponents([{ key: 'server', type: 'server', host: 'h' }], [{ type: 'server', host: 'h2' }, { key: 'server' }])
assert.deepEqual(avoid.inputKeys, ['server-2', 'server'])
assert.deepEqual(avoid.keyMap, { server: 'server' })
// update keeps omitted, '' clears
const prevServer = [{ key: 'server', type: 'server', host: 'h', port: 22, service: 's', access: 'rdp', consoleUrl: 'https://h/' }]
const upd = computeComponents(prevServer, [{ key: 'server', service: '' }])
assert.deepEqual(upd.components, [{ key: 'server', type: 'server', host: 'h', port: 22, access: 'rdp', consoleUrl: 'https://h/' }])
assert.deepEqual(upd.keyMap, { server: 'server' })
// type change within a category keeps fields and renumbers an auto key
const sameCat = computeComponents([{ key: 'admin', type: 'admin', url: 'https://a', webUsername: 'root' }], [{ key: 'admin', type: 'business' }])
assert.deepEqual(sameCat.components, [{ key: 'business', type: 'business', url: 'https://a', webUsername: 'root' }])
assert.deepEqual(sameCat.keyMap, { business: 'admin' }, 'passwords travel with the component')
// type change across categories keeps only the name
const crossCat = computeComponents([{ key: 'server', type: 'server', host: 'h', service: 's', name: 'db' }], [{ key: 'server', type: 'admin' }])
assert.deepEqual(crossCat.components, [{ key: 'admin', type: 'admin', name: 'db' }])
assert.deepEqual(crossCat.keyMap, { admin: 'server' })
// a manually-keyed component keeps its key on type change
const manual = computeComponents([{ key: 'db-primary', type: 'server', host: 'h' }], [{ key: 'db-primary', type: 'admin', url: 'https://a' }])
assert.equal(manual.components[0].key, 'db-primary')
assert.equal(manual.components[0].host, undefined)
// errors
assert.throws(() => computeComponents([{ key: 'business', type: 'business', url: 'https://b' }], [{ key: 'business', type: 'server' }]), code('env/missing-field'), 'server needs a host')
assert.throws(() => computeComponents([], [{ type: 'admin', url: 'javascript:alert(1)' }]), code('env/invalid-url'))
assert.throws(() => computeComponents([], [{ type: 'server', host: 'h', consoleUrl: 'ftp://x' }]), code('env/invalid-url'))
assert.throws(() => computeComponents([], [{ type: 'server', host: 'h', access: 'telnet' }]), code('env/invalid-access'))
assert.throws(() => computeComponents([], [{ type: 'server', host: 'h', port: 70000 }]), code('env/invalid-port'))
assert.throws(() => computeComponents([], [{ type: 'db' }]), code('env/unknown-type'))
assert.throws(() => computeComponents([], [{ key: 'nope' }]), code('env/component-not-found'))
assert.throws(() => computeComponents([{ key: 'admin', type: 'admin' }], [{ key: 'admin' }, { key: 'admin' }]), code('env/duplicate-key'))
assert.throws(() => computeComponents([], 'x'), code('env/invalid-input'))
assert.throws(() => computeComponents([], ['x']), code('env/invalid-input'))
// a key that does not exist yet but comes with a type is treated as a new component
const fresh = computeComponents([], [{ key: 'whatever', type: 'tenant', url: 'https://t' }])
assert.deepEqual(fresh.inputKeys, ['tenant'])
console.log('✓ computeComponents')

// migrateEnv — v1/v2 planes and v3 server records become components
const v2 = migrateEnv({ id: 'dev', name: '开发环境', version: 'v1.0.0', businessUrl: 'https://b', adminUrl: 'https://a', tenantUrl: 'https://t', loginUsername: 'devuser', adminUsername: 'root', businessBackendUsername: 'svc', tags: ['dev'], createdAt: NOW, updatedAt: NOW, history: [] })
assert.deepEqual(v2.components, [
  { key: 'business', type: 'business', url: 'https://b', webUsername: 'devuser', backendUsername: 'svc' },
  { key: 'admin', type: 'admin', url: 'https://a', webUsername: 'root' },
  { key: 'tenant', type: 'tenant', url: 'https://t', webUsername: 'devuser' },
])
assert.equal(v2.createdAt, NOW)
const v3server = migrateEnv({ id: 'dns', name: 'DNS', kind: 'server', host: '192.168.1.53', port: 53, access: 'ssh', service: 'DNS', serverUsername: 'ops' })
assert.deepEqual(v3server.components, [{ key: 'server', type: 'server', host: '192.168.1.53', port: 53, access: 'ssh', service: 'DNS', serverUsername: 'ops' }])
const v3web = migrateEnv({ id: 'x', name: 'X', businessUrl: 'https://b', adminUrl: 'https://a' })
assert.deepEqual(v3web.components.map((c) => c.key), ['business', 'admin'], 'no tenant component without tenantUrl')
const v4 = migrateEnv({ id: 'y', name: 'Y', components: [{ key: 'admin', type: 'admin', url: 'https://a' }] })
assert.deepEqual(v4.components, [{ key: 'admin', type: 'admin', url: 'https://a' }])
assert.throws(() => migrateEnv(null), code('env/invalid-record'))
console.log('✓ migrateEnv')

// computeNextEnv
const made = computeNextEnv(null, { id: 'My Test', name: '测试环境', version: 'v1.0.0', components: [{ type: 'server', host: 'h1' }, { type: 'admin', url: 'https://a' }], tags: 'a, b' }, TYPES, NOW)
assert.equal(made.env.id, 'my-test')
assert.equal(made.env.name, '测试环境')
assert.equal(made.env.version, 'v1.0.0')
assert.deepEqual(made.env.tags, ['a', 'b'])
assert.deepEqual(made.env.components.map((c) => c.key), ['server', 'admin'])
assert.deepEqual(made.keyMap, {})
assert.deepEqual(made.inputKeys, ['server', 'admin'])
assert.equal(made.env.history.length, 0)
assert.equal(made.env.createdAt, NOW)
envSchema.parse(made.env)
const empty = computeNextEnv(null, { id: 'e', name: 'E' }, TYPES, NOW)
assert.deepEqual(empty.env.components, [], 'components are optional on create')
assert.equal(empty.env.version, '')
assert.throws(() => computeNextEnv(null, { id: 'x' }, TYPES, NOW), code('env/missing-field'), 'name required')
assert.throws(() => computeNextEnv(null, { id: 'x', name: 'X', components: [{ type: 'admin', url: 'ftp://a' }] }, TYPES, NOW), code('env/invalid-url'))
// update: omitted fields kept, '' clears, version change records history
const updated = computeNextEnv(made.env, { version: 'v1.1.0', changeNote: '升级', note: 'x', components: [{ key: 'server', host: 'h2' }, { key: 'admin', url: 'https://a2', webUsername: '' }] }, TYPES, NOW)
assert.equal(updated.env.version, 'v1.1.0')
assert.equal(updated.env.history.length, 1)
assert.deepEqual(updated.env.history[0], { version: 'v1.0.0', note: '升级', at: NOW })
assert.equal(updated.env.note, 'x')
assert.equal(updated.env.name, '测试环境')
assert.deepEqual(updated.env.components, [{ key: 'server', type: 'server', host: 'h2', access: 'ssh' }, { key: 'admin', type: 'admin', url: 'https://a2' }])
assert.deepEqual(updated.keyMap, { server: 'server', admin: 'admin' })
// components omitted → unchanged
const untouched = computeNextEnv(made.env, { name: 'renamed' }, TYPES, NOW)
assert.deepEqual(untouched.env.components, made.env.components)
assert.deepEqual(untouched.keyMap, { server: 'server', admin: 'admin' }, 'components omitted from the input keep their keys so passwords survive')
assert.deepEqual(untouched.inputKeys, [])
assert.equal(untouched.env.history.length, 0, 'no history when version unchanged')
// version change without a note is allowed
const noNote = computeNextEnv(made.env, { version: 'v2' }, TYPES, NOW)
assert.equal(noNote.env.history[0].note, undefined)
// history capped at 50, newest first
let big = made.env
for (let i = 0; i < 60; i++) big = computeNextEnv(big, { version: `v3.${i}.0` }, TYPES, NOW).env
assert.equal(big.history.length, 50)
assert.equal(big.history[0].version, 'v3.58.0')
assert.throws(() => computeNextEnv(null, 'x', TYPES, NOW), code('env/invalid-input'))
console.log('✓ computeNextEnv')

// normalizeSecrets — v1 / v2 / v3 / v4 payload shapes
assert.deepEqual(normalizeSecrets({ loginPassword: 'l', adminPassword: 'a' }), { components: { business: { webPassword: 'l' }, tenant: { webPassword: 'l' }, admin: { webPassword: 'a' } } })
assert.deepEqual(
  normalizeSecrets({ web: { admin: 'a', business: ' b ' }, backend: { admin: 'ba' }, server: { password: ' sp ' } }),
  { components: { admin: { webPassword: 'a', backendPassword: 'ba' }, business: { webPassword: 'b' }, server: { serverPassword: 'sp' } } },
)
assert.deepEqual(normalizeSecrets({ components: { admin: { webPassword: 'A', backendPassword: '' }, 'db-primary': { serverPassword: ' S ' } } }), { components: { admin: { webPassword: 'A' }, 'db-primary': { serverPassword: 'S' } } })
assert.deepEqual(normalizeSecrets(undefined), { components: {} })
assert.deepEqual(normalizeSecrets('garbage'), { components: {} })
console.log('✓ normalizeSecrets')

// computeNextSecrets — carry by key, write on input, '' clears, removed components drop out
const cur = { components: { admin: { webPassword: 'A', backendPassword: 'BA' }, business: { webPassword: 'B' }, server: { serverPassword: 'S' } } }
const nextComps = [{ key: 'admin', type: 'admin' }, { key: 'business', type: 'business' }, { key: 'db', type: 'server', host: 'h' }]
const carried = computeNextSecrets(cur, nextComps, { admin: 'admin', business: 'business', db: 'server' }, ['admin', 'business', 'db'], [{ key: 'admin' }, { key: 'business', webPassword: '' }, { key: 'server', type: 'server', host: 'h' }])
assert.deepEqual(carried, { components: { admin: { webPassword: 'A', backendPassword: 'BA' }, db: { serverPassword: 'S' } } })
const written = computeNextSecrets(undefined, [{ key: 'admin', type: 'admin' }], { admin: 'admin' }, ['admin'], [{ type: 'admin', webPassword: 'W', backendPassword: ' B ' }])
assert.deepEqual(written, { components: { admin: { webPassword: 'W', backendPassword: 'B' } } })
const cleared = computeNextSecrets(cur, [{ key: 'admin', type: 'admin' }], { admin: 'admin' }, ['admin'], [{ key: 'admin', webPassword: '', backendPassword: '' }])
assert.deepEqual(cleared, { components: {} })
assert.deepEqual(computeNextSecrets(cur, [], {}, [], []), { components: {} }, 'all components removed')
console.log('✓ computeNextSecrets')

// resolveAccounts / viewOf / accountsOf — defaults, inheritance, sources
const env = computeNextEnv(null, {
  id: 'dev', name: '开发环境', version: 'v1.0.0',
  components: [{ type: 'admin', url: 'https://a.example.com' }, { type: 'business', url: 'https://b.example.com', webUsername: 'biz', backendUsername: 'svc' }, { type: 'tenant' }, { type: 'server', host: 'db.internal', port: 2222, serverUsername: 'ops', service: 'db' }],
}, TYPES, NOW).env
const secrets = { components: { admin: { webPassword: 'A' }, business: { backendPassword: 'B' }, server: { serverPassword: 'S' } } }
const settings = { webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root' }
const accounts = resolveAccounts(env, secrets, settings, {})
assert.deepEqual(accounts.admin, {
  web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
  backend: { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' },
})
assert.deepEqual(accounts.business, {
  web: { username: 'biz', usernameSource: 'custom', hasPassword: true, passwordSource: 'admin' },
  backend: { username: 'svc', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom' },
})
assert.deepEqual(accounts.tenant, {
  web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' },
  backend: { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' },
}, 'tenant web password inherits from the admin component even without a url')
assert.deepEqual(accounts.server, { server: { username: 'ops', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom' } })
// no admin password → nothing to inherit; config default backend password applies
const bare = resolveAccounts(env, { components: { business: { backendPassword: 'B' } } }, settings, { backendPassword: 'BE' })
assert.deepEqual(bare.admin.web, { username: 'admin', usernameSource: 'default', hasPassword: false, passwordSource: 'none' })
assert.equal(bare.admin.backend.passwordSource, 'config')
assert.equal(bare.business.web.hasPassword, false)
assert.equal(bare.tenant.backend.passwordSource, 'config')
assert.deepEqual(bare.server.server, { username: 'ops', usernameSource: 'custom', hasPassword: false, passwordSource: 'none' }, 'server password never inherits admin web password')
const serverDefault = resolveAccounts(env, {}, settings, { serverPassword: 'SP' })
assert.deepEqual(serverDefault.server.server, { username: 'ops', usernameSource: 'custom', hasPassword: true, passwordSource: 'config' })
assert.deepEqual(serverDefault.business.server || resolveAccounts(computeNextEnv(null, { id: 's', name: 'S', components: [{ type: 'server', host: 'h' }] }, TYPES, NOW).env, {}, undefined, undefined).server.server, { username: 'root', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }, 'settings/defaults optional')
// second admin component: the first admin WITH a password is the source
const twoAdmins = computeNextEnv(null, { id: 'x', name: 'X', components: [{ type: 'admin' }, { type: 'admin', url: 'https://a2' }, { type: 'business' }] }, TYPES, NOW).env
const two = resolveAccounts(twoAdmins, { components: { 'admin-2': { webPassword: 'A2' } } }, settings, {})
assert.deepEqual(two.admin.web, { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'admin' }, 'an admin without its own password also takes the first admin password')
assert.equal(two['admin-2'].web.passwordSource, 'custom')
assert.equal(two.business.web.passwordSource, 'admin')
assert.equal(two.business.backend.passwordSource, 'admin')
// view
const view = viewOf(env, secrets, settings, {})
assert.equal(view.id, 'dev')
assert.equal(view.versionHistory.length, 0)
assert.deepEqual(view.tags, [])
assert.deepEqual(view.components.map((c) => [c.key, c.type, c.typeLabel, c.category]), [['admin', 'admin', '管理面', 'web'], ['business', 'business', '业务面', 'web'], ['tenant', 'tenant', '租户面', 'web'], ['server', 'server', '服务器', 'server']])
assert.equal(view.components[0].url, 'https://a.example.com')
assert.equal(view.components[1].web.username, 'biz')
assert.equal(view.components[3].host, 'db.internal')
assert.equal(view.components[3].port, 2222)
assert.equal(view.components[3].accessLabel, 'SSH')
assert.equal(view.components[3].service, 'db')
assert.equal(view.components[3].account.username, 'ops')
assert.equal(JSON.stringify(view).includes('"A"'), false, 'no plaintext without reveal')
const revealed = viewOf(env, secrets, settings, {}, true)
assert.equal(revealed.components[1].web.password, 'A')
assert.equal(revealed.components[1].backend.password, 'B')
assert.equal(revealed.components[3].account.password, 'S')
assert.deepEqual(accountsOf(revealed), {
  admin: { web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom', password: 'A' }, backend: { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'admin', password: 'A' } },
  business: { web: { username: 'biz', usernameSource: 'custom', hasPassword: true, passwordSource: 'admin', password: 'A' }, backend: { username: 'svc', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom', password: 'B' } },
  tenant: { web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'admin', password: 'A' }, backend: { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'admin', password: 'A' } },
  server: { server: { username: 'ops', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom', password: 'S' } },
})
assert.deepEqual(accountsOf({ components: [] }), {})
// extended types follow their category
const extTypes = resolveTypes([{ key: 'bastion', label: '堡垒机', category: 'server' }, { key: 'report', label: '报表', category: 'web' }])
const extEnv = computeNextEnv(null, { id: 'e', name: 'E', components: [{ type: 'bastion', host: 'b' }, { type: 'report', url: 'https://r' }] }, extTypes, NOW).env
const extView = viewOf(extEnv, {}, DEFAULT_SETTINGS, {}, false, extTypes)
assert.equal(extView.components[0].typeLabel, '堡垒机'); assert.equal(extView.components[0].category, 'server'); assert.equal(extView.components[0].account.username, 'root')
assert.equal(extView.components[1].typeLabel, '报表'); assert.equal(extView.components[1].category, 'web'); assert.equal(extView.components[1].web.username, 'admin'); assert.equal(extView.components[1].backend.username, 'sopuser')
assert.equal(serverLoginCommand(extView.components[0]), 'ssh root@b')
assert.throws(() => computeNextEnv(null, { id: 'e', name: 'E', components: [{ type: 'bastion', host: 'b' }] }, TYPES, NOW), code('env/unknown-type'), 'unknown without the extension configured')
console.log('✓ resolveAccounts / viewOf / accountsOf')

// serverLoginCommand (component view level)
assert.equal(serverLoginCommand(view.components[3]), 'ssh ops@db.internal -p 2222')
assert.equal(serverLoginCommand({ host: '192.168.1.53', access: 'ssh', account: { username: 'root' } }), 'ssh root@192.168.1.53')
assert.equal(serverLoginCommand({ host: 'h', port: 22, access: 'ssh' }), 'ssh root@h', 'default ssh port omitted; default user root')
assert.equal(serverLoginCommand({ host: 'h', port: 3390, access: 'rdp' }), 'mstsc /v:h:3390')
assert.equal(serverLoginCommand({ host: 'h', port: 3389, access: 'rdp' }), 'mstsc /v:h')
assert.equal(serverLoginCommand({ host: 'h', access: 'web', consoleUrl: 'https://c.example.com/' }), 'https://c.example.com/')
assert.equal(serverLoginCommand({ host: 'h', access: 'other' }), '')
assert.equal(serverLoginCommand({ host: '[fe80::1]', port: 2222, access: 'ssh', account: { username: 'ops' } }), 'ssh ops@fe80::1 -p 2222')
assert.equal(serverLoginCommand({}), '')
console.log('✓ serverLoginCommand')

// schema strictness: unknown keys rejected; domain shape; config schema declared
assert.throws(() => envSchema.parse({ ...env, bogus: 1 }))
assert.throws(() => envSchema.parse({ ...env, components: [{ key: 'a', type: 'admin', bogus: 1 }] }))
assert.throws(() => settingsSchema.parse({ webUsername: '', backendUsername: 'x' }))
assert.equal(API_PREFIX, '/api/env-manager')
assert.equal(envDomain.name, 'envmanager')
assert.equal(envDomain.version, 4)
assert.deepEqual(envDomain.compatibleVersions, [1, 2, 3])
assert.deepEqual(Object.keys(DEFAULT_SETTINGS), ['webUsername', 'backendUsername', 'serverUsername'])
assert.deepEqual(DEFAULT_COMPONENT, { type: 'server' })
assert.deepEqual(BUILTIN_TYPES.map((t) => t.label), ['管理面', '业务面', '租户面', '服务器'])
assert.ok(Config && typeof Config === 'object', 'plugin Config (extraTypes) declared')
assert.ok(envDomain.tables.envs.valueSchema && envDomain.tables.settings.valueSchema)
envDomain.tables.envs.valueSchema.parse({ id: 'legacy', kind: 'server', host: '1.2.3.4' }, 'stored records are lenient and migrated on read')
console.log('✓ schema/domain')

console.log('\nALL TESTS PASSED')

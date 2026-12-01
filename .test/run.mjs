// Unit tests for the pure logic of index.js (run with stubs in place).
import assert from 'node:assert/strict'
import {
  slugifyId, compact, computeNextEnv, computeSecretsPatch, normalizeSecrets, resolveAccounts, viewOf, accountsOf,
  envSchema, settingsSchema, EnvError, envDomain, API_PREFIX, DEFAULT_SETTINGS,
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
envSchema.parse(created)
assert.throws(() => computeNextEnv(null, { id: 'x', name: 'X', businessUrl: 'https://b.example.com' }), code('env/missing-field'), 'adminUrl required on create')
console.log('✓ computeNextEnv create')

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
console.log('✓ computeSecretsPatch')

// normalizeSecrets — legacy mapping
assert.deepEqual(normalizeSecrets({ loginPassword: 'l', adminPassword: 'a' }), { web: { admin: 'a', business: 'l' }, backend: {} })
assert.deepEqual(normalizeSecrets({ web: { admin: 'a', business: ' b ', tenant: '' }, backend: { admin: 'ba' }, loginPassword: 'ignored' }), { web: { admin: 'a', business: 'b' }, backend: { admin: 'ba' } })
assert.deepEqual(normalizeSecrets(undefined), { web: {}, backend: {} })
assert.deepEqual(normalizeSecrets('garbage'), { web: {}, backend: {} })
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

// schema strictness: unknown keys rejected; domain shape
assert.throws(() => envSchema.parse({ ...env, bogus: 1 }))
assert.throws(() => settingsSchema.parse({ webUsername: '', backendUsername: 'x' }))
assert.equal(API_PREFIX, '/api/env-manager')
assert.equal(envDomain.name, 'envmanager')
assert.equal(envDomain.version, 2)
assert.deepEqual(envDomain.compatibleVersions, [1])
assert.ok(envDomain.tables.envs.valueSchema && envDomain.tables.settings.valueSchema)
console.log('✓ schema/domain')

console.log('\nALL TESTS PASSED')

// Unit tests for the pure logic of index.js (v5 component model + type registry; run with stubs in place).
import assert from 'node:assert/strict'
import {
  slugifyId, compact, normalizeHost, normalizeWebUrl, computeComponents, migrateEnv, upgradeComponents, computeNextEnv, normalizeSecrets, computeNextSecrets,
  resolveAccounts, serverLoginCommand, viewOf, accountsOf, resolveTypes, normalizeRequired, assertRequiredPasswords, planTypeUpgrade, deletedBuiltinTypes,
  envSchema, settingsSchema, typeSchema, EnvError, envDomain, API_PREFIX, DEFAULT_SETTINGS, DEFAULT_REQUIRED, BUILTIN_TYPES, FORMER_BUILTIN_TYPES, DEFAULT_COMPONENT,
  describeCertError, probeUrl, formatCheck,
} from '../index.js'

const NOW = '2026-12-01T07:00:00.000Z'
const code = (expected) => (e) => e instanceof EnvError && e.code === expected
// 升级后的典型类型表：内置「主机」+ 仍在使用的旧内置 Web 类型（已转为自定义类型）
const FORMER_ROWS = FORMER_BUILTIN_TYPES.map((f) => ({ key: f.key, label: f.label, category: f.category, required: { ...f.required } }))
const TYPES = resolveTypes([], FORMER_ROWS)
const WEB_REQ = { url: true, webPassword: true }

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

// normalizeRequired — only category-valid flags survive; server host is always required
assert.deepEqual(normalizeRequired('web', { url: true, host: true, port: true, webPassword: true, webUsername: false }), { url: true, webPassword: true })
assert.deepEqual(normalizeRequired('server', { port: true }), { port: true, host: true })
assert.deepEqual(normalizeRequired('server', undefined), { host: true })
assert.deepEqual(normalizeRequired('web', 'garbage'), {})
console.log('✓ normalizeRequired')

// resolveTypes — only 主机 is built-in; former builtin web types live on as stored custom types
assert.deepEqual(BUILTIN_TYPES.map((t) => t.key), ['server'], 'only the host type is built-in')
assert.deepEqual(BUILTIN_TYPES.map((t) => t.required), [{ host: true }])
assert.deepEqual(FORMER_BUILTIN_TYPES.map((t) => [t.key, t.required]), [['admin', WEB_REQ], ['business', WEB_REQ], ['tenant', WEB_REQ], ['console', { url: true }]])
assert.deepEqual(TYPES.map((t) => t.key), ['server', 'admin', 'business', 'tenant', 'console'])
assert.deepEqual(TYPES.map((t) => t.builtin), [true, false, false, false, false], 'former builtin web types are custom types')
assert.deepEqual(TYPES.slice(1, 4).map((t) => t.required), [WEB_REQ, WEB_REQ, WEB_REQ], 'former web types keep url + web password required')
assert.equal(TYPES[4].required.url, true)
assert.ok(resolveTypes().every((t) => t.builtin === true) && resolveTypes().length === 1, 'fresh install: only the host type')
const ext = resolveTypes([{ key: 'bastion', label: '堡垒机', category: 'server' }, { key: 'report', label: '报表' }, { key: '', label: '' }])
assert.equal(ext.length, 3)
assert.deepEqual(ext[1], { key: 'bastion', label: '堡垒机', category: 'server', builtin: false, required: { host: true } })
assert.equal(ext[2].category, 'web', 'category defaults to web')
assert.deepEqual(ext[2].required, {}, 'extension types start without extra required flags unless configured')
assert.deepEqual(resolveTypes([{ key: 'report', label: '报表', required: { url: true, bogus: true } }])[1].required, { url: true }, 'extension required flags from config')
// stored rows override the builtin label / required and add custom types; config extras are only seeded when absent
const stored = resolveTypes([], [
  { key: 'server', label: '机器', category: 'server', required: { port: true } },
  { key: 'admin', label: '后台', category: 'web', required: { url: true, backendPassword: true } },
  { key: 'bastion', label: '堡垒机', category: 'server', required: { port: true } },
])
assert.equal(stored[0].label, '机器')
assert.deepEqual(stored[0].required, { host: true, port: true }, 'stored required flags replace the builtin defaults; host stays required')
assert.equal(stored[1].label, '后台')
assert.deepEqual(stored[1].required, { url: true, backendPassword: true }, 'stored custom type keeps its own flags')
assert.deepEqual(stored[2], { key: 'bastion', label: '堡垒机', category: 'server', builtin: false, required: { port: true, host: true } })
assert.deepEqual(resolveTypes([{ key: 'bastion', label: '改过也没用' }], [{ key: 'bastion', label: '堡垒机', category: 'server' }])[1].label, '堡垒机', 'stored custom type wins over config seed')
assert.throws(() => resolveTypes([], [{ key: 'Bad Key', label: 'x' }]), code('env/invalid-type'))
assert.throws(() => resolveTypes([], [{ key: 'x' }]), code('env/invalid-type'), 'stored custom type needs a label')
assert.throws(() => resolveTypes([{ key: 'Bad Key', label: 'x' }]), code('env/invalid-type'))
assert.throws(() => resolveTypes([{ key: 'x' }]), code('env/invalid-type'), 'label required')
assert.throws(() => resolveTypes([{ key: 'x', label: 'x', category: 'db' }]), code('env/invalid-type'))
assert.throws(() => resolveTypes([{ key: 'server', label: 'dup' }]), code('env/invalid-type'), 'builtin keys are reserved')
assert.deepEqual(resolveTypes([{ key: 'admin', label: '管理面' }]).map((t) => [t.key, t.builtin]), [['server', true], ['admin', false]], 'former builtin keys may be seeded as custom types')
assert.deepEqual(resolveTypes([{ key: 'a', label: 'a' }, { key: 'a', label: 'b' }]).map((t) => t.key), ['server', 'a'], 'duplicate config keys are seeded once')
// ≤ 1.3 saved the web account as required; such rows read as the new default (url + web password)
const legacyRow = resolveTypes([], [{ key: 'admin', label: '管理面', category: 'web', required: { url: true, webUsername: true, webPassword: true } }])
assert.deepEqual(legacyRow[1].required, WEB_REQ, 'legacy default required flags are upgraded')
assert.deepEqual(resolveTypes([], [{ key: 'admin', label: '管理面', category: 'web', required: { url: true, webUsername: true, webPassword: true, backendUsername: true } }])[1].required, { url: true, webUsername: true, webPassword: true, backendUsername: true }, 'customized flags are kept')
// deleted builtin: a tombstone row hides it and survives restarts; it can be restored
const tomb = [{ key: 'server', label: '主机', category: 'server', required: { host: true }, deleted: true }]
assert.deepEqual(resolveTypes([], tomb), [], 'deleted builtin is hidden')
assert.deepEqual(resolveTypes([{ key: 'server', label: 'x' }], tomb), [], 'config extras do not resurrect a deleted builtin')
assert.deepEqual(deletedBuiltinTypes(tomb), [{ key: 'server', label: '主机', category: 'server' }])
assert.deepEqual(deletedBuiltinTypes([{ key: 'server', label: '主机', category: 'server', required: { host: true } }]), [], 'not deleted')
assert.deepEqual(resolveTypes([], [...tomb, { key: 'admin', label: '管理面', category: 'web' }]).map((t) => t.key), ['admin'])
const shape = (list) => list.map((t) => ({ key: t.key, label: t.label, category: t.category, required: { ...normalizeRequired(t.category, t.required) } }))
assert.deepEqual(shape(resolveTypes(undefined)), shape(resolveTypes()))
assert.deepEqual(shape(resolveTypes('garbage')), shape(resolveTypes()))
assert.deepEqual(shape(resolveTypes([], 'garbage')), shape(resolveTypes()))
console.log('✓ resolveTypes')

// planTypeUpgrade — former builtin web types stay available only while in use
assert.deepEqual(planTypeUpgrade([], ['admin', 'console', 'custom']), [
  { key: 'admin', label: '管理面', category: 'web', required: WEB_REQ },
  { key: 'console', label: 'Web 控制台', category: 'web', required: { url: true } },
], 'in-use former builtins without a row get a default row; unknown keys are ignored')
assert.deepEqual(planTypeUpgrade([], ['server', 'bastion']), [], 'nothing to do when no former builtin is in use')
assert.deepEqual(planTypeUpgrade([{ key: 'admin', label: '后台', category: 'web', required: { url: true, webUsername: true, webPassword: true } }], ['admin']), [
  { key: 'admin', label: '后台', category: 'web', required: WEB_REQ },
], 'legacy required flags on an existing row are upgraded, the custom label is kept')
assert.deepEqual(planTypeUpgrade([{ key: 'admin', label: '后台', category: 'web', required: { url: true, backendPassword: true } }], ['admin']), [], 'customized rows are untouched')
assert.deepEqual(planTypeUpgrade([{ key: 'admin', label: '后台', category: 'web', required: { url: true, webUsername: true, webPassword: true } }], []), [
  { key: 'admin', label: '后台', category: 'web', required: WEB_REQ },
], 'a saved row is upgraded regardless of use (it is a custom type now)')
assert.deepEqual(planTypeUpgrade([{ key: 'server', label: '主机', category: 'server', required: { host: true } }], ['server']), [])
console.log('✓ planTypeUpgrade / deletedBuiltinTypes')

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

// computeComponents — create (auto keys); web types need a url (builtin required flags), passwords checked later
const created = computeComponents([], [{ type: 'server', host: '192.168.1.53', service: 'DNS / DHCP' }, { type: 'admin', url: 'https://a.example.com' }, { type: 'business', url: 'https://b.example.com' }, { type: 'business', url: 'https://b2.example.com' }], TYPES)
assert.deepEqual(created.components.map((c) => c.key), ['server', 'admin', 'business', 'business-2'])
assert.deepEqual(created.components[0], { key: 'server', type: 'server', host: '192.168.1.53', service: 'DNS / DHCP' })
assert.equal(created.components[1].url, 'https://a.example.com')
assert.equal(created.components[2].url, 'https://b.example.com')
assert.deepEqual(created.keyMap, {})
assert.deepEqual(created.inputKeys, ['server', 'admin', 'business', 'business-2'])
assert.equal(JSON.stringify(created.components).includes('webPassword'), false, 'passwords never land in the record')
// auto key avoids keys referenced later in the same input
const avoid = computeComponents([{ key: 'server', type: 'server', host: 'h' }], [{ type: 'server', host: 'h2' }, { key: 'server' }])
assert.deepEqual(avoid.inputKeys, ['server-2', 'server'])
assert.deepEqual(avoid.keyMap, { server: 'server' })
// update keeps omitted, '' clears
const prevServer = [{ key: 'server', type: 'server', host: 'h', port: 22, service: 's' }]
const upd = computeComponents(prevServer, [{ key: 'server', service: '' }])
assert.deepEqual(upd.components, [{ key: 'server', type: 'server', host: 'h', port: 22 }])
assert.deepEqual(upd.keyMap, { server: 'server' })
// type change within a category keeps fields and renumbers an auto key
const sameCat = computeComponents([{ key: 'admin', type: 'admin', url: 'https://a', webUsername: 'root' }], [{ key: 'admin', type: 'business' }], TYPES)
assert.deepEqual(sameCat.components, [{ key: 'business', type: 'business', url: 'https://a', webUsername: 'root' }])
assert.deepEqual(sameCat.keyMap, { business: 'admin' }, 'passwords travel with the component')
// type change across categories keeps only the name
const crossCat = computeComponents([{ key: 'server', type: 'server', host: 'h', service: 's', name: 'db' }], [{ key: 'server', type: 'admin', url: 'https://a' }], TYPES)
assert.deepEqual(crossCat.components, [{ key: 'admin', type: 'admin', name: 'db', url: 'https://a' }])
assert.deepEqual(crossCat.keyMap, { admin: 'server' })
// a manually-keyed component keeps its key on type change
const manual = computeComponents([{ key: 'db-primary', type: 'server', host: 'h' }], [{ key: 'db-primary', type: 'admin', url: 'https://a' }], TYPES)
assert.equal(manual.components[0].key, 'db-primary')
assert.equal(manual.components[0].host, undefined)
// errors
assert.throws(() => computeComponents([{ key: 'business', type: 'business', url: 'https://b' }], [{ key: 'business', type: 'server' }], TYPES), code('env/missing-field'), 'server needs a host')
assert.throws(() => computeComponents([], [{ type: 'admin' }], TYPES), code('env/missing-field'), 'builtin web types require a url')
assert.throws(() => computeComponents([], [{ type: 'tenant' }], TYPES), (e) => code('env/missing-field')(e) && /租户面/.test(e.message) && /地址/.test(e.message), 'error names the type and the field')
assert.throws(() => computeComponents([], [{ type: 'admin', url: '' }], TYPES), code('env/missing-field'), 'clearing the url of a web type is refused')
assert.throws(() => computeComponents([], [{ type: 'admin', url: 'javascript:alert(1)' }], TYPES), code('env/invalid-url'))
assert.throws(() => computeComponents([], [{ type: 'admin', url: 'ssh://h' }], TYPES), (e) => code('env/invalid-url')(e) && /主机/.test(e.message), 'non-web schemes are rejected with a hint to use 主机')
// 主机（没有 Web 界面的机器，如 DNS）：只记 IP / 端口
const noWeb = computeComponents([], [{ type: 'server', host: 'dns.internal', service: 'DNS' }]).components[0]
assert.deepEqual({ host: noWeb.host, consoleUrl: noWeb.consoleUrl }, { host: 'dns.internal', consoleUrl: undefined })
assert.deepEqual(computeComponents([], [{ type: 'server', host: '1.1.1.1:22', service: 'SSH 后端' }]).components[0], { key: 'server', type: 'server', host: '1.1.1.1', port: 22, service: 'SSH 后端' })
// Web 地址：IP:端口 / 域名 / 域名/路径 自动补全 http://；完整 http(s) 地址原样保留
const webUrl = (url) => computeComponents([], [{ type: 'business', url }], TYPES).components[0].url
assert.equal(webUrl('1.1.1.1:31943'), 'http://1.1.1.1:31943')
assert.equal(webUrl('app.example.com'), 'http://app.example.com')
assert.equal(webUrl('app.example.com/portal/'), 'http://app.example.com/portal/')
assert.equal(webUrl('[::1]:8080'), 'http://[::1]:8080')
assert.equal(webUrl('https://1.1.1.1:31943/x'), 'https://1.1.1.1:31943/x')
assert.equal(normalizeWebUrl('  '), '')
// 主机关联：web 内容用 hostKey 指向同环境的主机内容；#n 引用同批次提交的第 n 项
const linked = computeComponents([{ key: 'server', type: 'server', host: '1.1.1.1', port: 22 }], [{ key: 'server' }, { key: 'business', type: 'business', url: '1.1.1.1:31943', hostKey: 'server' }], TYPES)
assert.equal(linked.components[1].hostKey, 'server')
assert.equal(linked.components[1].url, 'http://1.1.1.1:31943')
// 整表提交时引用一个不在提交列表里的主机 = 显式无效关联
assert.throws(() => computeComponents([{ key: 'server', type: 'server', host: '1.1.1.1' }], [{ type: 'business', url: 'https://b', hostKey: 'server' }], TYPES), code('env/invalid-host-link'))
const positional = computeComponents([], [{ type: 'server', host: '10.0.0.9' }, { type: 'console', url: 'https://10.0.0.9:8443/', hostKey: '#1' }], TYPES)
assert.deepEqual(positional.components.map((c) => [c.key, c.hostKey]), [['server', undefined], ['console', 'server']])
assert.throws(() => computeComponents([], [{ type: 'console', url: 'https://c', hostKey: 'nope' }], TYPES), code('env/invalid-host-link'))
assert.throws(() => computeComponents([], [{ type: 'admin', url: 'https://a', hostKey: 'x' }, { type: 'tenant', url: 'https://t', hostKey: 'admin' }], TYPES), code('env/invalid-host-link'), 'a web component is not a host')
// 删除主机后，指向它的旧关联静默失效；显式清空用 ''
const stale = computeComponents([{ key: 'server', type: 'server', host: 'h' }, { key: 'business', type: 'business', url: 'https://b', hostKey: 'server' }], [{ key: 'business' }], TYPES)
assert.deepEqual(stale.components, [{ key: 'business', type: 'business', url: 'https://b' }])
const unlinked = computeComponents([{ key: 'server', type: 'server', host: 'h' }, { key: 'business', type: 'business', url: 'https://b', hostKey: 'server' }], [{ key: 'server' }, { key: 'business', hostKey: '' }], TYPES)
assert.equal(unlinked.components[1].hostKey, undefined)
assert.throws(() => computeComponents([], [{ type: 'server', host: 'h', port: 70000 }]), code('env/invalid-port'))
assert.throws(() => computeComponents([], [{ type: 'db' }]), code('env/unknown-type'))
assert.throws(() => computeComponents([], [{ key: 'nope' }]), code('env/component-not-found'))
assert.throws(() => computeComponents([{ key: 'admin', type: 'admin', url: 'https://a' }], [{ key: 'admin' }, { key: 'admin' }], TYPES), code('env/duplicate-key'))
assert.throws(() => computeComponents([], 'x'), code('env/invalid-input'))
assert.throws(() => computeComponents([], ['x']), code('env/invalid-input'))
// a key that does not exist yet but comes with a type is treated as a new component
const fresh = computeComponents([], [{ key: 'whatever', type: 'tenant', url: 'https://t' }], TYPES)
assert.deepEqual(fresh.inputKeys, ['tenant'])
// configured required flags: port / service become mandatory for server types
const strictTypes = resolveTypes([], [{ key: 'bastion', label: '堡垒机', category: 'server', required: { port: true, service: true } }])
assert.throws(() => computeComponents([], [{ type: 'bastion', host: 'b' }], strictTypes), code('env/missing-field'), 'configured port requirement')
assert.throws(() => computeComponents([], [{ type: 'bastion', host: 'b', port: 2222 }], strictTypes), (e) => code('env/missing-field')(e) && /服务说明/.test(e.message))
assert.deepEqual(computeComponents([], [{ type: 'bastion', host: 'b', port: 2222, service: '跳板' }], strictTypes).components, [{ key: 'bastion', type: 'bastion', host: 'b', port: 2222, service: '跳板' }])
// relaxed builtin: url no longer required when the stored type says so
const relaxed = resolveTypes([], [{ key: 'tenant', label: '租户面', required: { url: false, webPassword: true } }])
assert.deepEqual(computeComponents([], [{ type: 'tenant' }], relaxed).components, [{ key: 'tenant', type: 'tenant' }])
// account flags mean "explicit value required" (default account does not count); builtin web types no longer require an explicit Web account
assert.deepEqual(DEFAULT_REQUIRED.web, { url: true, webPassword: true })
assert.deepEqual(computeComponents([], [{ type: 'business', url: 'https://b' }], TYPES).components, [{ key: 'business', type: 'business', url: 'https://b' }], 'Web account optional: default admin applies')
const legacyTypes = resolveTypes([], [{ key: 'admin', label: '管理面', category: 'web', required: { url: true, webUsername: true, webPassword: true } }])
assert.deepEqual(legacyTypes[1].required, { url: true, webPassword: true }, 'a stored builtin row equal to the <=1.3 default is upgraded to the new default')
const explicitTypes = resolveTypes([], [{ key: 'admin', label: '管理面', category: 'web', required: { url: true, webUsername: true, webPassword: true, backendUsername: true } }, { key: 'bastion', label: '堡垒机', category: 'server', required: { serverUsername: true } }])
assert.deepEqual(explicitTypes[1].required, { url: true, webUsername: true, webPassword: true, backendUsername: true }, 'a stored builtin row that differs from the legacy default is kept as saved')
assert.throws(() => computeComponents([], [{ type: 'admin', url: 'https://a' }], explicitTypes), (e) => code('env/missing-field')(e) && /Web 账号/.test(e.message), 'explicit Web account requirement')
assert.throws(() => computeComponents([], [{ type: 'admin', url: 'https://a', webUsername: 'ops' }], explicitTypes), (e) => code('env/missing-field')(e) && /后端账号/.test(e.message), 'explicit backend account requirement')
assert.deepEqual(computeComponents([], [{ type: 'admin', url: 'https://a', webUsername: 'ops', backendUsername: 'svc' }], explicitTypes).components[0], { key: 'admin', type: 'admin', url: 'https://a', webUsername: 'ops', backendUsername: 'svc' })
assert.throws(() => computeComponents([], [{ type: 'bastion', host: 'b' }], explicitTypes), (e) => code('env/missing-field')(e) && /系统账号/.test(e.message), 'explicit system account requirement')
console.log('✓ computeComponents')

// migrateEnv — v1/v2 planes and v3 server records become components
const v2 = migrateEnv({ id: 'dev', name: '开发环境', version: 'v1.0.0', businessUrl: 'https://b', adminUrl: 'https://a', tenantUrl: 'https://t', loginUsername: 'devuser', adminUsername: 'root', businessBackendUsername: 'svc', tags: ['dev'], createdAt: NOW, updatedAt: NOW, history: [] })
assert.deepEqual(v2.components, [
  { key: 'business', type: 'business', url: 'https://b', webUsername: 'devuser', backendUsername: 'svc' },
  { key: 'admin', type: 'admin', url: 'https://a', webUsername: 'root' },
  { key: 'tenant', type: 'tenant', url: 'https://t', webUsername: 'devuser' },
])
assert.equal(v2.createdAt, NOW)
const v3server = migrateEnv({ id: 'dns', name: 'DNS', kind: 'server', host: '192.168.1.53', port: 53, service: 'DNS', serverUsername: 'ops' })
assert.deepEqual(v3server.components, [{ key: 'server', type: 'server', host: '192.168.1.53', port: 53, service: 'DNS', serverUsername: 'ops' }])
const v3web = migrateEnv({ id: 'x', name: 'X', businessUrl: 'https://b', adminUrl: 'https://a' })
assert.deepEqual(v3web.components.map((c) => c.key), ['business', 'admin'], 'no tenant component without tenantUrl')
const v4 = migrateEnv({ id: 'y', name: 'Y', components: [{ key: 'admin', type: 'admin', url: 'https://a' }] })
assert.deepEqual(v4.components, [{ key: 'admin', type: 'admin', url: 'https://a' }])
// ≤1.3 的主机带 Web 控制台地址：拆成独立的「Web 控制台」内容并关联到该主机；登录方式字段已移除
const v3console = migrateEnv({ id: 'jump', name: 'J', kind: 'server', host: '10.0.0.1', port: 3390, consoleUrl: 'https://jump.example.com/', service: '跳板机' }, TYPES)
assert.deepEqual(v3console.components, [
  { key: 'server', type: 'server', host: '10.0.0.1', port: 3390, service: '跳板机' },
  { key: 'console', type: 'console', url: 'https://jump.example.com/', hostKey: 'server' },
])
const v5console = migrateEnv({ id: 'z', name: 'Z', components: [{ key: 'server', type: 'server', host: 'h', consoleUrl: 'https://h/' }, { key: 'console', type: 'custom', url: 'https://c', consoleUrl: 'https://h/x' }] }, resolveTypes([{ key: 'custom', label: '自定义', category: 'web' }, { key: 'console', label: 'Web 控制台', category: 'web' }]))
assert.deepEqual(v5console.components.map((c) => [c.key, c.type, c.access, c.hostKey]), [['server', 'server', undefined, undefined], ['console-2', 'console', undefined, 'server'], ['console', 'custom', undefined, undefined]], 'the split console follows its host and avoids the taken key')
assert.throws(() => migrateEnv(null), code('env/invalid-record'))
assert.throws(() => migrateEnv({ id: 'bad', name: 'bad', something: 1 }), code('env/invalid-record'), 'unrecognised record shapes are reported instead of silently becoming planes')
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
assert.deepEqual(updated.env.components, [{ key: 'server', type: 'server', host: 'h2' }, { key: 'admin', type: 'admin', url: 'https://a2' }])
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

// resolveAccounts / viewOf / accountsOf — defaults and sources (passwords never inherit)
const env = computeNextEnv(null, {
  id: 'dev', name: '开发环境', version: 'v1.0.0',
  components: [{ type: 'admin', url: 'https://a.example.com' }, { type: 'business', url: 'https://b.example.com', webUsername: 'biz', backendUsername: 'svc' }, { type: 'tenant', url: 'https://t.example.com' }, { type: 'server', host: 'db.internal', port: 2222, serverUsername: 'ops', service: 'db' }],
}, TYPES, NOW).env
const secrets = { components: { admin: { webPassword: 'A', backendPassword: 'AB' }, business: { webPassword: 'B', backendPassword: 'BB' }, tenant: { webPassword: 'T' }, server: { serverPassword: 'S' } } }
const settings = { webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root' }
const accounts = resolveAccounts(env, secrets, settings, {})
assert.deepEqual(accounts.admin, {
  web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
  backend: { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
})
assert.deepEqual(accounts.business, {
  web: { username: 'biz', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom' },
  backend: { username: 'svc', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom' },
})
assert.deepEqual(accounts.tenant, {
  web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom' },
  backend: { username: 'sopuser', usernameSource: 'default', hasPassword: false, passwordSource: 'none' },
}, 'each web app uses its own password; a backend password without own value and without default is unset')
assert.deepEqual(accounts.server, { server: { username: 'ops', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom' } })
// required password checks (effective result: own value or the matching default password)
assert.doesNotThrow(() => assertRequiredPasswords(env, accounts, TYPES), 'every web app has its own password')
const noTenantPw = resolveAccounts(env, { components: { admin: { webPassword: 'A' }, business: { webPassword: 'B' } } }, settings, {})
assert.throws(() => assertRequiredPasswords(env, noTenantPw, TYPES), (e) => code('env/missing-field')(e) && /租户面/.test(e.message) && /Web 密码/.test(e.message), 'a web app without its own password is refused even though other apps have one')
const noAdminPw = resolveAccounts(env, { components: { business: { webPassword: 'B' } } }, settings, {})
assert.throws(() => assertRequiredPasswords(env, noAdminPw, TYPES), (e) => code('env/missing-field')(e) && /管理面/.test(e.message) && /Web 密码/.test(e.message), 'admin without a web password is refused')
const withDefault = resolveAccounts(env, {}, settings, { backendPassword: 'BE' })
assert.throws(() => assertRequiredPasswords(env, withDefault, TYPES), code('env/missing-field'), 'default backend password does not satisfy the web password requirement')
const pwTypes = resolveTypes([], [{ ...FORMER_ROWS[0], required: { url: true, webPassword: true, backendPassword: true } }, { key: 'bastion', label: '堡垒机', category: 'server', required: { serverPassword: true } }])
const pwEnv = computeNextEnv(null, { id: 'p', name: 'P', components: [{ type: 'admin', url: 'https://a' }, { type: 'bastion', host: 'b' }] }, pwTypes, NOW).env
const pwAccounts = resolveAccounts(pwEnv, { components: { admin: { webPassword: 'A', backendPassword: 'AB' }, bastion: { serverPassword: 'S' } } }, settings, {})
assert.doesNotThrow(() => assertRequiredPasswords(pwEnv, pwAccounts, pwTypes))
assert.throws(() => assertRequiredPasswords(pwEnv, resolveAccounts(pwEnv, { components: { admin: { webPassword: 'A', backendPassword: 'AB' } } }, settings, {}), pwTypes), (e) => code('env/missing-field')(e) && /堡垒机/.test(e.message) && /密码/.test(e.message), 'configured server password requirement')
assert.throws(() => assertRequiredPasswords(pwEnv, resolveAccounts(pwEnv, { components: { admin: { webPassword: 'A' }, bastion: { serverPassword: 'S' } } }, settings, {}), pwTypes), (e) => code('env/missing-field')(e) && /后端密码/.test(e.message), 'backend password requirement is no longer satisfied by the web password')
const beTypes = resolveTypes([], [{ key: 'admin', label: '管理面', required: { url: true, backendPassword: true } }])
const beEnv = computeNextEnv(null, { id: 'be', name: 'BE', components: [{ type: 'admin', url: 'https://a', webPassword: 'W' }] }, beTypes, NOW).env
assert.throws(() => assertRequiredPasswords(beEnv, resolveAccounts(beEnv, {}, settings, {}), beTypes), (e) => code('env/missing-field')(e) && /后端密码/.test(e.message), 'configured backend password requirement without any fallback')
assert.doesNotThrow(() => assertRequiredPasswords(pwEnv, resolveAccounts(pwEnv, { components: { admin: { webPassword: 'A' }, bastion: { serverPassword: 'S' } } }, settings, { backendPassword: 'BE' }), pwTypes), 'default backend password satisfies the requirement')
assert.doesNotThrow(() => assertRequiredPasswords({ components: [] }, {}, undefined), 'no components → no checks')
// config default backend / host passwords apply; web passwords never have a default
const bare = resolveAccounts(env, { components: { business: { backendPassword: 'B' } } }, settings, { backendPassword: 'BE' })
assert.deepEqual(bare.admin.web, { username: 'admin', usernameSource: 'default', hasPassword: false, passwordSource: 'none' })
assert.equal(bare.admin.backend.passwordSource, 'config')
assert.equal(bare.business.web.hasPassword, false)
assert.equal(bare.tenant.backend.passwordSource, 'config')
assert.deepEqual(bare.server.server, { username: 'ops', usernameSource: 'custom', hasPassword: false, passwordSource: 'none' }, 'host password never inherits anything')
const serverDefault = resolveAccounts(env, {}, settings, { serverPassword: 'SP' })
assert.deepEqual(serverDefault.server.server, { username: 'ops', usernameSource: 'custom', hasPassword: true, passwordSource: 'config' })
assert.deepEqual(serverDefault.business.server || resolveAccounts(computeNextEnv(null, { id: 's', name: 'S', components: [{ type: 'server', host: 'h' }] }, TYPES, NOW).env, {}, undefined, undefined).server.server, { username: 'root', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }, 'settings/defaults optional')
// two admin components: each needs its own password
const twoAdmins = computeNextEnv(null, { id: 'x', name: 'X', components: [{ type: 'admin', url: 'https://a1' }, { type: 'admin', url: 'https://a2' }, { type: 'business', url: 'https://b' }] }, TYPES, NOW).env
const two = resolveAccounts(twoAdmins, { components: { 'admin-2': { webPassword: 'A2' } } }, settings, {})
assert.deepEqual(two.admin.web, { username: 'admin', usernameSource: 'default', hasPassword: false, passwordSource: 'none' }, 'no inheritance from the other admin component')
assert.equal(two['admin-2'].web.passwordSource, 'custom')
assert.equal(two.business.web.passwordSource, 'none')
assert.equal(two.business.backend.passwordSource, 'none')
// view
const view = viewOf(env, secrets, settings, {}, false, TYPES)
assert.equal(view.id, 'dev')
assert.equal(view.versionHistory.length, 0)
assert.deepEqual(view.tags, [])
assert.deepEqual(view.components.map((c) => [c.key, c.type, c.typeLabel, c.category]), [['admin', 'admin', '管理面', 'web'], ['business', 'business', '业务面', 'web'], ['tenant', 'tenant', '租户面', 'web'], ['server', 'server', '主机', 'server']])
// web 内容附带关联主机摘要（host），主机附带被引用列表（links）
const linkedView = viewOf({ id: 'l', name: 'L', version: '', tags: [], createdAt: NOW, updatedAt: NOW, history: [], components: [{ key: 'server', type: 'server', host: '1.1.1.1', port: 22, service: 'SSH 后端' }, { key: 'business', type: 'business', url: 'http://1.1.1.1:31943', hostKey: 'server', webUsername: 'u' }] }, { components: { server: { serverPassword: 'pw' } } }, DEFAULT_SETTINGS, {}, false, TYPES)
const [hostView, webView] = linkedView.components
assert.equal(webView.host.summary, '1.1.1.1:22')
assert.equal(webView.host.loginCommand, 'ssh root@1.1.1.1')
assert.equal(webView.host.service, 'SSH 后端')
assert.deepEqual(hostView.links, [{ key: 'business', typeLabel: '业务面', name: undefined }])
assert.equal(JSON.stringify(webView).includes('pw'), false, 'host summary carries no password')
assert.equal(view.components[0].url, 'https://a.example.com')
assert.equal(view.components[1].web.username, 'biz')
assert.equal(view.components[3].host, 'db.internal')
assert.equal(view.components[3].port, 2222)
assert.equal(view.components[3].service, 'db')
assert.equal(view.components[3].account.username, 'ops')
assert.equal(JSON.stringify(view).includes('"A"'), false, 'no plaintext without reveal')
const revealed = viewOf(env, secrets, settings, {}, true, TYPES)
assert.equal(revealed.components[1].web.password, 'B')
assert.equal(revealed.components[1].backend.password, 'BB')
assert.equal(revealed.components[3].account.password, 'S')
assert.deepEqual(accountsOf(revealed), {
  admin: { web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom', password: 'A' }, backend: { username: 'sopuser', usernameSource: 'default', hasPassword: true, passwordSource: 'custom', password: 'AB' } },
  business: { web: { username: 'biz', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom', password: 'B' }, backend: { username: 'svc', usernameSource: 'custom', hasPassword: true, passwordSource: 'custom', password: 'BB' } },
  tenant: { web: { username: 'admin', usernameSource: 'default', hasPassword: true, passwordSource: 'custom', password: 'T' }, backend: { username: 'sopuser', usernameSource: 'default', hasPassword: false, passwordSource: 'none' } },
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
assert.equal(serverLoginCommand({ host: '192.168.1.53', account: { username: 'root' } }), 'ssh root@192.168.1.53')
assert.equal(serverLoginCommand({ host: 'h', port: 22 }), 'ssh root@h', 'default ssh port omitted; default user root')
assert.equal(serverLoginCommand({ host: 'h' }), 'ssh root@h', 'web access no longer exists on hosts; a console is a separate web component, so a legacy value falls back to ssh')
assert.equal(serverLoginCommand({ host: '[fe80::1]', port: 2222, account: { username: 'ops' } }), 'ssh ops@fe80::1 -p 2222')
assert.equal(serverLoginCommand({}), '')
console.log('✓ serverLoginCommand')

// schema strictness: unknown keys rejected; domain shape; config schema declared
assert.throws(() => envSchema.parse({ ...env, bogus: 1 }))
assert.throws(() => envSchema.parse({ ...env, components: [{ key: 'a', type: 'admin', bogus: 1 }] }))
assert.throws(() => settingsSchema.parse({ webUsername: '', backendUsername: 'x' }))
assert.deepEqual(typeSchema.parse({ key: 'bastion', label: '堡垒机', category: 'server', required: { port: true } }), { key: 'bastion', label: '堡垒机', category: 'server', required: { port: true } })
assert.throws(() => typeSchema.parse({ key: 'Bad', label: 'x', category: 'web' }))
assert.throws(() => typeSchema.parse({ key: 'x', label: 'x', category: 'db' }))
assert.throws(() => typeSchema.parse({ key: 'x', label: 'x', category: 'web', bogus: 1 }))
assert.equal(API_PREFIX, '/api/env-manager')
assert.equal(envDomain.name, 'envmanager')
assert.equal(envDomain.version, 5)
assert.deepEqual(envDomain.compatibleVersions, [1, 2, 3, 4])
assert.deepEqual(Object.keys(DEFAULT_SETTINGS), ['webUsername', 'backendUsername', 'serverUsername'])
assert.deepEqual(DEFAULT_COMPONENT, { type: 'server' })
assert.deepEqual(BUILTIN_TYPES.map((t) => [t.key, t.label, t.category]), [['server', '主机', 'server']], 'only 主机 is built-in')
assert.deepEqual(DEFAULT_REQUIRED, { web: { url: true, webPassword: true }, server: { host: true } })
assert.deepEqual(FORMER_BUILTIN_TYPES.map((t) => t.label), ['管理面', '业务面', '租户面', 'Web 控制台'])
assert.equal(normalizeWebUrl('1.1.1.1:31943'), 'http://1.1.1.1:31943')
assert.equal(normalizeWebUrl('mailto:a@b.c'), 'mailto:a@b.c')
assert.ok(envDomain.tables.envs.valueSchema && envDomain.tables.settings.valueSchema && envDomain.tables.types.valueSchema)
envDomain.tables.envs.valueSchema.parse({ id: 'legacy', kind: 'server', host: '1.2.3.4' }, 'stored records are lenient and migrated on read')
console.log('✓ schema/domain')

// certificate / connectivity text
assert.equal(describeCertError('DEPTH_ZERO_SELF_SIGNED_CERT'), '证书为自签名')
assert.equal(describeCertError('SELF_SIGNED_CERT_IN_CHAIN'), '证书为自签名')
assert.equal(describeCertError('CERT_HAS_EXPIRED'), '证书已过期')
assert.equal(describeCertError('ERR_TLS_CERT_ALTNAME_INVALID'), '证书与地址域名不匹配')
assert.equal(describeCertError('UNABLE_TO_VERIFY_LEAF_SIGNATURE'), '证书链不受信任')
assert.equal(describeCertError('SOMETHING_ELSE'), '证书不受信任')
assert.equal(describeCertError(undefined), '证书不受信任')
assert.deepEqual(await probeUrl('not a url'), { state: 'fail', code: 'EINVALID', message: '地址无效', ms: 0 })
const warnView = { id: 'w', name: '证书环境', components: [{ key: 'a', typeLabel: '业务面', category: 'web', url: 'https://a.example.com/' }, { key: 'b', typeLabel: '主机', category: 'server', host: '1.2.3.4' }] }
const warnCheck = { id: 'w', checkedAt: NOW, results: [{ key: 'a', category: 'web', target: 'https://a.example.com/', state: 'warn', status: 200, ms: 5, tlsError: '证书已过期' }, { key: 'b', category: 'server', target: '1.2.3.4', state: 'fail', code: 'EACCES', message: '连接被本机拒绝（防火墙或安全软件禁止 DeepSeek Harness 访问该地址或端口）', ms: 0 }], summary: { ok: 0, warn: 1, error: 0, fail: 1, skip: 0 } }
const warnText = formatCheck(warnCheck, warnView)
assert.match(warnText, /^证书环境（w）  部分不可达  /)
assert.match(warnText, /业务面  https:\/\/a\.example\.com\/   HTTP 200 · 5 ms（证书已过期）/)
assert.match(warnText, /主机  1\.2\.3\.4   连接被本机拒绝（防火墙或安全软件禁止 DeepSeek Harness 访问该地址或端口）/)
assert.match(formatCheck({ ...warnCheck, summary: { ok: 0, warn: 1, error: 0, fail: 0, skip: 0 } }, warnView), /^证书环境（w）  可达，证书有提醒  /)
assert.match(formatCheck({ ...warnCheck, summary: { ok: 0, warn: 0, error: 0, fail: 2, skip: 0 } }, warnView), /^证书环境（w）  全部不可达  /)
console.log('✓ connectivity text')

console.log('\nALL TESTS PASSED')

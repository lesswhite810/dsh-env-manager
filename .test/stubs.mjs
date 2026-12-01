// Temporary stubs so index.js's pure functions can be unit-tested outside DSH.
// MUST be removed before install_bundle (they would shadow the real packages).
// Usage: node .test/stubs.mjs   (then run tests, then: rm -rf node_modules/@deepseek-ai)
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const stub = join(root, 'node_modules', '@deepseek-ai')
for (const pkg of ['dsh-tools', 'dsh-storage-domain', 'dsh-credentials']) {
  mkdirSync(join(stub, pkg), { recursive: true })
  writeFileSync(join(stub, pkg, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${pkg}`, version: '0.0.0-stub', type: 'module', main: 'index.js', exports: { '.': './index.js' } }))
}
writeFileSync(join(stub, 'dsh-tools', 'index.js'), 'export function defineTool(def) { return def }\nexport const name = \'tools\'\n')
writeFileSync(join(stub, 'dsh-storage-domain', 'index.js'), 'export function defineDomain(spec) { return { ...spec, __stub: true } }\nexport function domainTable(schema) { return { valueSchema: schema } }\nexport const name = \'storage-domain\'\n')
writeFileSync(join(stub, 'dsh-credentials', 'index.js'), 'export function credentialKey(scope, id) {\n  if (!/^[a-z][a-z0-9-]*$/.test(scope) || !/^[a-z][a-z0-9-]*$/.test(id)) throw new TypeError(\'bad key segment\')\n  return `${scope}/${id}`\n}\nexport const name = \'credentials\'\n')
// schemastery: minimal chainable stub (Config schema is only declared, never evaluated, in tests)
mkdirSync(join(stub, 'schemastery'), { recursive: true })
writeFileSync(join(stub, 'schemastery', 'package.json'), JSON.stringify({ name: '@deepseek-ai/schemastery', version: '0.0.0-stub', type: 'module', main: 'index.js', exports: { '.': './index.js' } }))
writeFileSync(join(stub, 'schemastery', 'index.js'), [
  'function node(kind, inner) {',
  '  const api = { __kind: kind, inner }',
  "  for (const m of ['pattern', 'required', 'default', 'description', 'role', 'min', 'max']) api[m] = (...args) => { if (m === 'default') api.__default = args[0]; return api }",
  '  return api',
  '}',
  'const Schema = Object.assign((inner) => node("schema", inner), {})',
  "for (const k of ['string', 'number', 'boolean', 'object', 'dict', 'array', 'union']) Schema[k] = (inner) => node(k, inner)",
  'export default Schema',
  '',
].join('\n'))
console.log('stubs ready')

#!/usr/bin/env bash
# Temporary stubs so index.js's pure functions can be unit-tested outside DSH.
# MUST be removed before install_bundle (they would shadow the real packages).
set -e
cd "$(dirname "$0")/.."
STUB="node_modules/@deepseek-ai"
for pkg in dsh-tools dsh-storage-domain dsh-credentials; do
  mkdir -p "$STUB/$pkg"
  printf '{"name":"@deepseek-ai/%s","version":"0.0.0-stub","type":"module","main":"index.js","exports":{".":"./index.js"}}\n' "$pkg" > "$STUB/$pkg/package.json"
done
cat > "$STUB/dsh-tools/index.js" <<'EOF'
export function defineTool(def) { return def }
export const name = 'tools'
EOF
cat > "$STUB/dsh-storage-domain/index.js" <<'EOF'
export function defineDomain(spec) { return { ...spec, __stub: true } }
export function domainTable(schema) { return { valueSchema: schema } }
export const name = 'storage-domain'
EOF
cat > "$STUB/dsh-credentials/index.js" <<'EOF'
export function credentialKey(scope, id) {
  if (!/^[a-z][a-z0-9-]*$/.test(scope) || !/^[a-z][a-z0-9-]*$/.test(id)) throw new TypeError('bad key segment')
  return `${scope}/${id}`
}
export const name = 'credentials'
EOF
echo "stubs ready"

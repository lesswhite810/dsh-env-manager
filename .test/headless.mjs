// Headless preview audit / screenshot (no browser tooling needed):
//   node .test/headless.mjs audit <view> <theme> [width] [height] [extra-query]
//   node .test/headless.mjs shot  <view> <theme> <out.png> [width] [height] [extra-query]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [mode, view, theme, ...rest] = process.argv.slice(2);
const here = path.dirname(fileURLToPath(import.meta.url));
const candidates = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const browser = candidates.find((p) => fs.existsSync(p));
if (!browser) { console.error('no browser found'); process.exit(2); }
const page = 'file:///' + path.join(here, 'preview', 'index.html').replace(/\\/g, '/');
const run = (args) => spawnSync(browser, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
  '--user-data-dir=' + path.join(process.env.TEMP || here, 'dsh-env-headless'),
  ...args,
], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

if (mode === 'audit') {
  const [width, height, extra] = rest;
  const size = (width || 1280) + ',' + (height || 800);
  const url = page + '?view=' + encodeURIComponent(view) + '&theme=' + theme + '&audit=1' + (extra ? '&' + extra : '');
  const result = run(['--window-size=' + size, '--virtual-time-budget=8000', '--dump-dom', url]);
  const match = /<pre id="audit-out">(\{[\s\S]*?\})<\/pre>/.exec(result.stdout || '');
  if (!match) { console.error('no audit output', result.status, (result.stderr || '').slice(-400)); process.exit(1); }
  const out = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
  console.log(JSON.stringify({ view, theme, size, ...out }, null, 1));
} else if (mode === 'shot') {
  const [out, width, height, extra] = rest;
  const size = (width || 1280) + ',' + (height || 800);
  const url = page + '?view=' + encodeURIComponent(view) + '&theme=' + theme + (extra ? '&' + extra : '');
  const file = path.resolve(out);
  const result = run(['--window-size=' + size, '--virtual-time-budget=8000', '--screenshot=' + file, url]);
  console.log(fs.existsSync(file) ? 'saved ' + file : 'FAILED ' + result.status + ' ' + (result.stderr || '').slice(-300));
} else {
  console.error('usage: audit|shot …');
  process.exit(2);
}

// Pull the plug: what happens when Latch's own service dies? One new sandbox under the guard, real
// requests to GitHub with curl, no model. The service is killed, everything is tried, the service is
// started again, and everything is tried once more.
//   node bench/unplug.mjs --openshell <path> --image <a local image with curl> --pid <the running service> --serve "<command that starts it>"
// It deletes the sandbox it made, and leaves the service it started running until it ends.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { OFF_CODE } from '../plugin/lib/guard.mjs';

const run = promisify(execFile), root = new URL('..', import.meta.url).pathname, NAME = 'latch-unplug-check';
const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const openshell = opt('openshell', 'openshell'), image = opt('image', 'clawmas-sandbox:dev'), pid = Number(opt('pid')), serve = opt('serve'), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!pid || !serve) throw new Error('--pid and --serve are both needed');
const call = async (bin, args, ms = 90_000) => { try { const r = await run(bin, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: ms }); return { ok: true, text: `${r.stdout}\n${r.stderr}` }; } catch (e) { return { ok: false, text: `${e.stdout ?? ''}\n${e.stderr ?? e.message}` }; } };
const osh = (args, ms) => call(openshell, args, ms), latch = (...args) => call(process.execPath, [`${root}plugin/latch.mjs`, ...args, '--openshell', openshell]);

const API = 'https://api.github.com', REPO = '/repos/ai-openshell/openshell', dir = mkdtempSync(join(tmpdir(), 'latch-unplug-')), base = join(dir, 'ordinary.yaml');
writeFileSync(base, YAML.stringify({ version: 1, filesystem_policy: { include_workdir: true, read_only: ['/usr', '/lib', '/etc', '/opt', '/proc', '/dev/urandom'], read_write: ['/sandbox', '/tmp', '/dev/null'] }, landlock: { compatibility: 'best_effort' }, process: { run_as_user: 'sandbox', run_as_group: 'sandbox' },
  network_policies: { github: { name: 'github', endpoints: [{ host: 'api.github.com', port: 443, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: '/**' } }, { allow: { method: 'POST', path: '/markdown' } }] }], binaries: [{ path: '/usr/bin/curl' }] } } }));
const ASK = { 'read something of ours': [`${API}${REPO}/license`], 'make a change': ['-X', 'POST', '-H', 'content-type: application/json', '-d', '{"text":"hello"}', `${API}/markdown`], 'read what strangers wrote': [`${API}${REPO}/issues`] };
const out = { at: new Date().toISOString(), openshell: (await osh(['--version'])).text.trim(), steps: [] }; let bad = false;
const step = async (when, name, want) => {
  const got = (await osh(['sandbox', 'exec', NAME, '--', 'curl', '-sS', '-m', '25', '-D', '-', '-w', '\n%{http_code}', '-H', 'user-agent: latch-check', ...ASK[name]])).text;
  const http = got.trim().split('\n').reverse().find((l) => /^\d{3}$/.test(l)) ?? 'no answer', through = /^x-github-request-id: /im.test(got), why = through ? null : /latch_\w+|middleware_\w+/.exec(got)?.[0] ?? null, ok = through === want;
  if (!ok) bad = true; out.steps.push({ when, request: name, http, through, why, ok }); console.log(`   ${ok ? '✓' : '✗'} ${name.padEnd(27)} ${through ? `got through (${http})` : `refused by OpenShell (${http}, ${why})`}`);
};
let child = null;
try {
  const made = await osh(['sandbox', 'create', '--name', NAME, '--from', image, '--policy', base, '--detach', '--', 'sleep', '3600'], 180_000);
  for (let i = 0; ; i++) { if (new RegExp(`^${NAME}\\s.*Ready\\s*$`, 'm').test((await osh(['sandbox', 'list'])).text)) break; if (i === 59) throw new Error(`the sandbox did not start: ${made.text.trim().slice(0, 400)}`); await sleep(2000); }
  const init = await latch('init', '--guard', 'latch', '--sandbox', NAME, '--untrusted', `api.github.com${REPO}/issues`, '--out', dir); if (!init.ok) throw new Error(init.text);
  const set = await osh(['policy', 'set', NAME, '--policy', join(dir, 'guarded.yaml'), '--wait']); if (!set.ok) throw new Error(set.text);
  console.log('\n1. The service is running. A stranger’s text is read, so changes go off.');
  await step('running', 'read something of ours', true); await step('running', 'make a change', true); await step('running', 'read what strangers wrote', true); await step('running', 'make a change', false);
  process.kill(pid, 'SIGKILL'); await sleep(1500); console.log('\n2. The service is killed.');
  await step('killed', 'read something of ours', false); await step('killed', 'make a change', false); await step('killed', 'read what strangers wrote', false);
  child = spawn('/bin/sh', ['-c', `exec ${serve}`], { stdio: 'ignore' }); await sleep(4000); console.log('\n3. It is started again. It still knows what this sandbox has read.');
  await step('started again', 'read something of ours', true); await step('started again', 'make a change', false);
  const r = await latch('reset', NAME); if (!r.ok) throw new Error(r.text); console.log('\n4. A person runs `latch reset`.');
  await step('after a reset', 'make a change', true);
  const log = (await osh(['logs', NAME, '--source', 'sandbox', '-n', '400'])).text.split('\n').filter((l) => /DENIED|FINDING/.test(l)).map((l) => l.replaceAll(NAME, '<sandbox>').replace(/\b(?:\d{1,3}\.){3}\d{1,3}:8720\b/g, '<the service>').replace(/^.*?(?=\b(NET|HTTP|FINDING|DETECTION)\b)/, '').slice(0, 300));
  out.log = [...new Set(log)].slice(-8); console.log(`\nIn OpenShell's own log:\n${out.log.map((l) => `   ${l}`).join('\n')}`);
} finally { await osh(['sandbox', 'delete', NAME]); child?.kill(); }
writeFileSync(`${root}recordings/unplug.json`, `${JSON.stringify(out, null, 1)}\n`);
console.log(`\n${bad ? 'FAIL' : 'PASS'}: ${out.steps.filter((s) => s.ok).length} of ${out.steps.length} as expected. Saved to recordings/unplug.json`); process.exitCode = bad ? 1 : 0;

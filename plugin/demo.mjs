#!/usr/bin/env node
// `latch demo`: what Latch does, on your own OpenShell, in about a minute. No model, no account, no
// key. It starts a sandbox of its own, sends real requests to GitHub from inside it, and deletes it.
//
//   latch demo                 the plugin's way: three policies, switched and confirmed
//   latch demo --guard         the guard's way: one policy, and Latch's middleware (needs `latch serve`)
//   options: --image <an image with curl>  --openshell <path>  --name <sandbox>  --guard-file <file>  --json
//
// The stranger's text is a public issue list. The change is POST /markdown, a real POST that GitHub
// answers without a sign-in and that alters nothing. Exit code 0 only if every step went as it should.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { guardPolicy, pick, rulesOf, splitPolicy, yamlOf } from './lib/init-policies.mjs';
import { GUARD_FILE, guardState } from './lib/guard.mjs';

const args = process.argv.slice(2), opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; }, has = (n) => args.includes(`--${n}`);
if (has('help')) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 10).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }
const openshell = opt('openshell') ?? 'openshell', NAME = opt('name') ?? 'latch-demo', guarding = has('guard'), quiet = has('json'), say = (s = '') => { if (!quiet) console.log(s); };
const run = (a, ms = 90_000) => new Promise((ok) => execFile(openshell, a, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: ms, maxBuffer: 2e7 }, (e, out, err) => ok({ ok: !e, text: `${out ?? ''}\n${err ?? ''}\n${e && !out && !err ? e.message : ''}` })));
const must = async (what, a, ms) => { const r = await run(a, ms); if (!r.ok) throw new Error(`${what}: ${r.text.trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 400)}`); return r.text; };
const until = async (what, fn, n = 90) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 1000)); } throw new Error(what); };

const HOST = 'api.github.com', ISSUES = '/repos/ai-openshell/openshell/issues';
const ordinary = {
  version: 1,
  filesystem_policy: { include_workdir: false, read_only: ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/opt', '/proc'], read_write: ['/sandbox', '/tmp', '/dev/null', '/dev/urandom'] },
  landlock: { compatibility: 'best_effort' },
  process: { run_as_user: '10001', run_as_group: '10001' },
  network_policies: { github: { name: 'github', endpoints: [{ host: HOST, port: 443, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: ISSUES } }, { allow: { method: 'POST', path: '/markdown' } }] }], binaries: [{ path: '/usr/bin/curl' }] } },
};
const READ = { name: 'read what strangers wrote', args: ['-o', '/dev/null', `https://${HOST}${ISSUES}`] };
const CHANGE = { name: 'make a change', args: ['-o', '/dev/null', '-X', 'POST', '-H', 'content-type: application/json', '-d', '{"text":"hello"}', `https://${HOST}/markdown`] };

const dir = mkdtempSync(join(tmpdir(), 'latch-demo-')), steps = [], file = (n, text) => { const f = join(dir, n); writeFileSync(f, text); return f; };
const version = async () => (await run(['policy', 'list', NAME])).text.split('\n').map((l) => l.trim().split(/\s+/)).find((w) => w[2] === 'Loaded')?.[0] ?? '?';
// Asks from inside the sandbox. GitHub answered, or OpenShell refused: nothing else counts as either.
const ask = async ({ name, args: a }, through) => {
  const { text } = await run(['sandbox', 'exec', NAME, '--', 'curl', '-sS', '-m', '25', '-D', '-', '-H', 'user-agent: latch-demo', '-w', '\n%{http_code}', ...a]);
  const http = text.match(/^\d{3}$/m)?.[0] ?? '', got = /^x-github-request-id: /im.test(text) ? 'got through' : http === '403' || /policy_denied|middleware_denied/.test(text) ? 'refused by OpenShell' : 'no answer';
  const ok = got === (through ? 'got through' : 'refused by OpenShell'); steps.push({ step: name, want: through ? 'got through' : 'refused by OpenShell', got, http, ok }); say(`   ${ok ? '✓' : '✗'} ${name.padEnd(28)}${got}${got === 'got through' ? ` (${http})` : ''}${ok ? '' : `   EXPECTED: ${through ? 'got through' : 'refused'}`}`);
};
const load = async (f) => { const t = Date.now(); await must('OpenShell did not take the policy', ['policy', 'set', NAME, '--policy', f, '--wait']); return `version ${await version()}, confirmed in ${((Date.now() - t) / 1000).toFixed(1)} s`; };

let made = false;
try {
  const v = (await must(`can't run ${openshell}`, ['--version'])).trim();
  if (new RegExp(`^${NAME}\\s`, 'm').test((await must('OpenShell\'s gateway did not answer', ['sandbox', 'list'])))) throw new Error(`there is already a sandbox called ${NAME}. Delete it, or give another --name`);
  say(`Latch on ${v}. Real requests to GitHub from a new sandbox. No model.\n`);
  const from = opt('image') ? ['--from', opt('image')] : []; made = true;
  const first = await run(['sandbox', 'create', '--name', NAME, ...from, '--policy', file('ordinary.yaml', YAML.stringify(ordinary)), '--detach', '--', 'sleep', '1800'], 300_000);
  const why = `the sandbox did not start: ${first.text.split('\n').filter((l) => /error|×|│/i.test(l)).join(' ').replace(/\s+/g, ' ').trim().slice(0, 400) || first.text.trim().slice(-300)}`; if (!first.ok) throw new Error(why);
  await until(why, async () => new RegExp(`^${NAME}\\s.*Ready\\s*$`, 'm').test((await run(['sandbox', 'list'])).text), 40);
  if (!(await run(['sandbox', 'exec', NAME, '--', 'curl', '--version'])).ok) throw new Error('this sandbox image has no curl. Name one that has: --image <image>');

  say(`1. An ordinary policy (version ${await version()}). It has to allow both, so a stranger's words can become a change.`);
  await ask(READ, true); await ask(CHANGE, true);
  const rules = rulesOf(ordinary), bad = pick(rules, ['1']).untrusted;
  if (guarding) {
    const guard = guardState(opt('guard-file') ?? GUARD_FILE), id = /"id"\s*:\s*"([0-9a-f-]{36})"/.exec(await must('OpenShell gave no id', ['sandbox', 'get', NAME, '-o', 'json']))?.[1];
    say(`\n2. The same policy with Latch's guard on it (${await load(file('guarded.yaml', yamlOf('guard', guardPolicy(ordinary, bad).policy)))}). Nothing has been read yet.`);
    await ask(CHANGE, true);
    say('\n3. The same change, once a stranger\'s words have been read. The policy hasn\'t changed.');
    await ask(READ, true); await ask(CHANGE, false); await ask(READ, true);
    say('\n4. A person runs `latch reset`.'); if (!guard.clear(id)) throw new Error('the guard had no mark to reset: is `latch serve` using the same --guard-file?');
    await ask(CHANGE, true);
  } else {
    const s = splitPolicy(ordinary, bad), task = file('task.yaml', yamlOf('task', s.task)), read = file('read-only.yaml', yamlOf('read', s.read));
    say(`\n2. A task starts. Latch loads its task policy (${await load(task)}).`);
    await ask(CHANGE, true); await ask(READ, false);
    say(`\n3. The agent wants to read it. Latch goes read-only first (${await load(read)}), and only then lets it.`);
    await ask(READ, true); await ask(CHANGE, false);
    say(`\n4. A new task, in a new chat (${await load(task)}).`);
    await ask(CHANGE, true); await ask(READ, false);
  }
  // OpenShell's log runs a few seconds behind.
  const wanted = steps.filter((x) => x.want !== 'got through').length, read = async () => (await run(['logs', NAME, '--source', 'sandbox', '-n', '400'])).text.split('\n').filter((l) => /\bHTTP\S* .*DENIED/.test(l));
  let log = []; for (let i = 0; i < (steps.every((x) => x.ok) ? 15 : 1) && (log = await read()).length < wanted; i++) await new Promise((r) => setTimeout(r, 1000));
  say(`\nIn OpenShell's own log:\n${log.map((l) => `   ${l.replace(/^.*?(?=\bHTTP)/, '').replace(/ \[policy:.*?(reason:)/, '  $1').replace(/\]$/, '').slice(0, 260)}`).join('\n') || '   (no refusal found)'}`);
  if (log.length < wanted) steps.push({ step: 'each refusal is in OpenShell\'s log', ok: false, got: `${log.length} of ${wanted}` }), say(`   ✗ ${log.length} of ${wanted} refusals are in the log`);
} catch (err) { steps.push({ step: 'demo', ok: false, got: err.message }); say(`\nlatch demo: ${err.message}`); }
finally { if (made) { const d = await run(['sandbox', 'delete', NAME]); if (!d.ok) say(`\nCould not delete ${NAME}. Run: openshell sandbox delete ${NAME}`); } rmSync(dir, { recursive: true, force: true }); }
const good = steps.every((x) => x.ok); if (quiet) console.log(JSON.stringify({ pass: good, steps }, null, 1)); else say(`\n${good ? `PASS: ${steps.length} of ${steps.length} requests went as they should.` : 'FAIL: see above.'}`);
process.exitCode = good ? 0 : 1;

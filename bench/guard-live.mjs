// The guard, live, on a policy NVIDIA ships today: NemoClaw's own `github` and `pypi` network
// presets, which allow any request to GitHub. No OpenClaw, no plugin and no policy switch: a second
// sandbox, Latch's middleware, and real requests to GitHub with curl. `POST /markdown` stands in
// for a change: it is a real POST that GitHub answers without a sign-in, and it alters nothing.
//   node bench/guard-live.mjs --openshell <path> --image <a local image with curl> [--guard-file <file>]
// Needs Latch's middleware running and registered as `latch` (SETUP.md, "The guard"). It deletes
// the sandbox it made at the end, and touches no other.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from '../plugin/node_modules/yaml/dist/index.js';

const run = promisify(execFile), root = new URL('..', import.meta.url).pathname, NAME = 'latch-guard-check';
const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const openshell = opt('openshell', 'openshell'), image = opt('image', 'clawmas-sandbox:dev'), guardArgs = opt('guard-file') ? ['--guard-file', opt('guard-file')] : [];
const call = async (bin, args, ms = 90_000) => { try { const r = await run(bin, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: ms }); return { ok: true, text: `${r.stdout}\n${r.stderr}` }; } catch (e) { return { ok: false, text: `${e.stdout ?? ''}\n${e.stderr ?? e.message}` }; } };
const osh = (args, ms) => call(openshell, args, ms), latch = (...args) => call(process.execPath, [`${root}plugin/latch.mjs`, ...args, '--openshell', openshell, ...guardArgs]);
const COMMIT = '94168c9c6990f91665ba99d1dc667c0280d263b6', PRESETS = ['github', 'pypi'];
const preset = async (n) => YAML.parse(await (await fetch(`https://raw.githubusercontent.com/NVIDIA/NemoClaw/${COMMIT}/crates/nemoclaw-authoring/src/network_presets/${n}.yaml`)).text()).grant;

// Everything in anyone's repository: issues, pull requests, comments, files. (GitHub also answers
// for a repository by number.)
const UNTRUSTED = 'api.github.com/repos/**,api.github.com/repositories/**';
const dir = mkdtempSync(join(tmpdir(), 'latch-guard-live-')), base = join(dir, 'nemoclaw.yaml');
// The presets are network rules only; the user to run as and the folders are from NemoClaw's own
// examples/features/explicit-policy.yaml.
const HOST_SIDE = { filesystem_policy: { include_workdir: false, read_only: ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/opt', '/proc'], read_write: ['/sandbox', '/tmp', '/dev/null', '/dev/urandom'] }, landlock: { compatibility: 'best_effort' }, process: { run_as_user: '10001', run_as_group: '10001' } };
writeFileSync(base, YAML.stringify({ version: 1, ...HOST_SIDE, network_policies: Object.fromEntries(await Promise.all(PRESETS.map(async (n) => [n, await preset(n)]))) }));
const out = { at: new Date().toISOString(), openshell: (await osh(['--version'])).text.trim(), nemoclaw: { commit: COMMIT, presets: PRESETS }, untrusted: UNTRUSTED.split(','), steps: [] };
const ISSUES = ['https://api.github.com/repos/NVIDIA/NemoClaw/issues'], POST = ['-X', 'POST', '-H', 'content-type: application/json', '-d', '{"text":"hello"}', 'https://api.github.com/markdown'],
  GIT = ['-X', 'POST', '-H', 'content-type: application/x-git-upload-pack-request', '-d', '0000', 'https://github.com/NVIDIA/NemoClaw.git/git-upload-pack'];
const request = async (args) => {
  const got = (await osh(['sandbox', 'exec', NAME, '--', 'curl', '-sS', '-m', '25', '-H', 'user-agent: latch-check', '-w', '\n%{http_code}', ...args])).text;
  const http = got.trim().split('\n').reverse().find((l) => /^\d{3}$/.test(l)) ?? 'no answer'; return { http, said: /latch_\w+/.exec(got)?.[0] ?? null, body: got.replace(/\s+/g, ' ').trim().slice(0, 300) };
};
let bad = false;
const step = async (name, want, args) => { const r = await request(args), through = /^[23]/.test(r.http), ok = through === want && (want || r.said === 'latch_changes_off'); if (!ok) bad = true; out.steps.push({ step: name, http: r.http, through, ok, ...(through ? {} : { openshellSaid: r.body }) }); console.log(`  ${ok ? 'as expected' : 'NOT EXPECTED'}: ${name}: ${through ? 'got through' : 'refused'} (${r.http})${through ? '' : ` ${r.body.slice(0, 200)}`}`); };
try {
  const made = await osh(['sandbox', 'create', '--name', NAME, '--from', image, '--policy', base, '--detach', '--', 'sleep', '3600'], 180_000);
  for (let i = 0; ; i++) { if (new RegExp(`^${NAME}\\s.*Ready\\s*$`, 'm').test((await osh(['sandbox', 'list'])).text)) break; if (i === 59) throw new Error(`the sandbox did not start: ${made.text.trim().slice(0, 400)}`); await new Promise((r) => setTimeout(r, 1000)); }
  console.log('NemoClaw’s presets as they are:'); await step('read strangers’ issues', true, ISSUES); await step('then send something to GitHub', true, POST);
  const init = await latch('init', '--guard', 'latch', '--sandbox', NAME, '--untrusted', UNTRUSTED, '--out', dir); if (!init.ok) throw new Error(init.text);
  const set = await osh(['policy', 'set', NAME, '--policy', join(dir, 'guarded.yaml'), '--wait']); if (!set.ok) throw new Error(set.text);
  console.log('With the guard:');
  await step('send something to GitHub, before reading anything', true, POST);
  await step('send something to another address (github.com), before reading anything', true, GIT);
  await step('read strangers’ issues', true, ISSUES);
  await step('send something to GitHub, after reading them', false, POST);
  await step('send something to another address (github.com), after reading them', false, GIT);
  await step('read a page on another trusted host', true, ['https://pypi.org/simple/pip/']);
  out.status = (await latch('status')).text.split('\n').find((l) => l.startsWith(NAME))?.replace(NAME, '<sandbox>'); console.log(`  latch status: ${out.status}`);
  const reset = await latch('reset', NAME); console.log(`  latch reset: ${reset.text.trim().split('\n')[0]}`); if (!reset.ok) bad = true;
  await step('send something to GitHub, after a person’s reset', true, POST);
  out.log = (await osh(['logs', NAME, '--source', 'sandbox', '-n', '400'])).text.split('\n').filter((l) => /DENIED/.test(l)).map((l) => l.replaceAll(NAME, '<sandbox>').replace(/^.*?(?=\b(NET|HTTP|FINDING|DETECTION)\b)/, '').slice(0, 300)).slice(-8);
} finally { await latch('reset', NAME); const d = await osh(['sandbox', 'delete', NAME]); console.log(d.ok ? 'sandbox deleted' : `could not delete ${NAME}`); }
mkdirSync(`${root}recordings`, { recursive: true }); writeFileSync(`${root}recordings/guard-live.json`, JSON.stringify(out, null, 1));
console.log(bad ? 'NOT as expected' : 'all as expected'); process.exit(bad ? 1 : 0);

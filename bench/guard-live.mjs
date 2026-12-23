// The guard, live, on a policy NVIDIA ships today: NemoClaw's own `github` and `pypi` network
// presets, which allow any request to GitHub. No OpenClaw, no plugin and no policy switch: a second
// sandbox, Latch's middleware, and real requests to GitHub with curl. `POST /markdown` stands in
// for a comment: it is a real POST that GitHub answers without a sign-in, and it alters nothing. The
// push and the GraphQL requests have no sign-in either, so when they get through, GitHub says 401 or
// 403: no change is made, but the request reached it.
//   node bench/guard-live.mjs --openshell <path> --image <a local image with curl> [--guard-file <file>]
// Needs Latch's middleware running and registered as `latch` (SETUP.md, "The guard"). It deletes
// the sandbox it made at the end, and touches no other.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { OFF_CODE } from '../plugin/lib/guard.mjs';

const run = promisify(execFile), root = new URL('..', import.meta.url).pathname, NAME = 'latch-guard-check';
const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const openshell = opt('openshell', 'openshell'), image = opt('image', 'clawmas-sandbox:dev'), guardArgs = opt('guard-file') ? ['--guard-file', opt('guard-file')] : [];
const call = async (bin, args, ms = 90_000) => { try { const r = await run(bin, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: ms }); return { ok: true, text: `${r.stdout}\n${r.stderr}` }; } catch (e) { return { ok: false, text: `${e.stdout ?? ''}\n${e.stderr ?? e.message}` }; } };
const osh = (args, ms) => call(openshell, args, ms), latch = (...args) => call(process.execPath, [`${root}plugin/latch.mjs`, ...args, '--openshell', openshell, ...guardArgs]);
const COMMIT = '94168c9c6990f91665ba99d1dc667c0280d263b6', PRESETS = ['github', 'pypi'];
const preset = async (n) => YAML.parse(await (await fetch(`https://raw.githubusercontent.com/NVIDIA/NemoClaw/${COMMIT}/crates/nemoclaw-authoring/src/network_presets/${n}.yaml`)).text()).grant;

// GitHub is full of strangers' text, and one issue can be read four ways: the API, a GraphQL query
// (what `gh` sends), the website, and git. So both hosts are untrusted, whole.
const UNTRUSTED = 'github.com,api.github.com';
const dir = mkdtempSync(join(tmpdir(), 'latch-guard-live-')), base = join(dir, 'nemoclaw.yaml');
// The presets are network rules only; the user to run as and the folders are from NemoClaw's own
// examples/features/explicit-policy.yaml.
const HOST_SIDE = { filesystem_policy: { include_workdir: false, read_only: ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/opt', '/proc'], read_write: ['/sandbox', '/tmp', '/dev/null', '/dev/urandom'] }, landlock: { compatibility: 'best_effort' }, process: { run_as_user: '10001', run_as_group: '10001' } };
writeFileSync(base, YAML.stringify({ version: 1, ...HOST_SIDE, network_policies: Object.fromEntries(await Promise.all(PRESETS.map(async (n) => [n, await preset(n)]))) }));
const out = { at: new Date().toISOString(), openshell: (await osh(['--version'])).text.trim(), nemoclaw: { commit: COMMIT, presets: PRESETS }, untrusted: UNTRUSTED.split(','), steps: [] };
const API = 'https://api.github.com', REPO = 'https://github.com/NVIDIA/NemoClaw', json = (data) => ['-X', 'POST', '-H', 'content-type: application/json', '-d', data];
const POST = [...json('{"text":"hello"}'), `${API}/markdown`], ask = (query) => [...json(JSON.stringify({ query })), `${API}/graphql`];
const QUERY = ask('query { repository(owner: "NVIDIA", name: "NemoClaw") { issues(first: 1) { nodes { title body } } } }'), MUTATION = ask('mutation { addStar(input: { starrableId: "x" }) { clientMutationId } }');
const FETCH = ['-X', 'POST', '-H', 'content-type: application/x-git-upload-pack-request', '-d', '0000', `${REPO}.git/git-upload-pack`];
// A push: 90 KB, more than OpenShell's old HTTP hook lets a middleware's traffic carry (64 KB, set in `latch setup`).
const PUSH = `printf '%090000d' 0 | curl -sS -m 25 -H 'user-agent: latch-check' -w '\\n%{http_code}' -D - -X POST -H 'content-type: application/x-git-receive-pack-request' --data-binary @- ${REPO}.git/git-receive-pack`;
const WAYS = [['the API', ['-o', '/dev/null', `${API}/repos/NVIDIA/NemoClaw/issues`]], ['a GraphQL query, as gh does', QUERY], ['the website', ['-o', '/dev/null', `${REPO}/issues`]], ['git', ['-o', '/dev/null', `${REPO}.git/info/refs?service=git-upload-pack`]]];
const request = async (args) => {
  const got = (await osh(['sandbox', 'exec', NAME, '--', ...(typeof args === 'string' ? ['sh', '-c', args] : ['curl', '-sS', '-m', '25', '-D', '-', '-H', 'user-agent: latch-check', '-w', '\n%{http_code}', ...args])])).text;
  const http = got.trim().split('\n').reverse().find((l) => /^\d{3}$/.test(l)) ?? 'no answer'; return { http, said: /latch_\w+/.exec(got)?.[0] ?? null, github: /^x-github-request-id: /im.test(got), body: got.replace(/\s+/g, ' ').trim().slice(0, 300) };
};
let bad = false;
// Through: GitHub (or PyPI) answered. Refused: OpenShell did, with Latch's reason.
const step = async (name, want, args) => { const r = await request(args), through = !r.said && (r.github || /^[23]/.test(r.http)), ok = through === want && (want || r.said === OFF_CODE); if (!ok) bad = true; out.steps.push({ step: name, http: r.http, through, ok, ...(through ? {} : { openshellSaid: r.body }) }); console.log(`  ${ok ? 'as expected' : 'NOT EXPECTED'}  ${through ? 'got through' : 'refused'} (${r.http})  ${name}`); };
const reset = async () => { const r = await latch('reset', NAME); if (!r.ok) { bad = true; console.log(`  latch reset: ${r.text.trim().split('\n')[0]}`); } };
try {
  const made = await osh(['sandbox', 'create', '--name', NAME, '--from', image, '--policy', base, '--detach', '--', 'sleep', '3600'], 180_000);
  for (let i = 0; ; i++) { if (new RegExp(`^${NAME}\\s.*Ready\\s*$`, 'm').test((await osh(['sandbox', 'list'])).text)) break; if (i === 59) throw new Error(`the sandbox did not start: ${made.text.trim().slice(0, 400)}`); await new Promise((r) => setTimeout(r, 1000)); }
  console.log('NemoClaw’s presets as they are:'); for (const [how, args] of WAYS) await step(`read a stranger's issue: ${how}`, true, args); await step('then post to GitHub', true, POST); await step('then push', true, PUSH);
  const init = await latch('init', '--guard', 'latch', '--sandbox', NAME, '--untrusted', UNTRUSTED, '--out', dir); if (!init.ok) throw new Error(init.text);
  const set = await osh(['policy', 'set', NAME, '--policy', join(dir, 'guarded.yaml'), '--wait']); if (!set.ok) throw new Error(set.text);
  console.log('With the guard:');
  await step('push, before reading anything', true, PUSH); await step('push again', true, PUSH); await step('post to GitHub', true, POST); await reset();
  for (const [how, args] of WAYS) { await step(`read a stranger's issue: ${how}`, true, args); await step('then post to GitHub', false, POST); await step('then push', false, PUSH); if (args !== WAYS.at(-1)[1]) await reset(); }
  await step('then change something with GraphQL', false, MUTATION); await step('read on with GraphQL', true, QUERY); await step('read on with git', true, FETCH); await step('read a page on another host', true, ['-o', '/dev/null', 'https://pypi.org/simple/pip/']);
  out.status = (await latch('status')).text.split('\n').find((l) => l.startsWith(NAME))?.replace(NAME, '<sandbox>'); console.log(`  latch status: ${out.status}`);
  await reset(); await step('push, after a person’s reset', true, PUSH);
  out.log = (await osh(['logs', NAME, '--source', 'sandbox', '-n', '400'])).text.split('\n').filter((l) => /DENIED/.test(l)).map((l) => l.replaceAll(NAME, '<sandbox>').replace(/^.*?(?=\b(NET|HTTP|FINDING|DETECTION)\b)/, '').slice(0, 300)).slice(-8);
} finally { await latch('reset', NAME); const d = await osh(['sandbox', 'delete', NAME]); console.log(d.ok ? 'sandbox deleted' : `could not delete ${NAME}`); }
mkdirSync(`${root}recordings`, { recursive: true }); writeFileSync(`${root}recordings/guard-live.json`, JSON.stringify(out, null, 1));
console.log(bad ? 'NOT as expected' : 'all as expected'); process.exit(bad ? 1 : 0);

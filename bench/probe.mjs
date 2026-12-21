// The same fixed requests, made from inside the real sandbox under each policy: no model, so
// nothing depends on what an assistant chooses to do. What counts is whether the request reached
// the server, as the server itself recorded it, not what curl printed. Made-up data only.
//   node bench/probe.mjs [sandbox]
// Stop the OpenClaw gateway first: this loads policies directly, and puts read-only back at the end.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHome, operatorTokenFrom, seed } from '../latch/home.mjs';
import { oneOffPolicy } from '../plugin/lib/grant.mjs';
import { randomBytes } from 'node:crypto';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { untrustedRules } from '../plugin/lib/prove.mjs';

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;
const os = `${root}bin/openshell`;
const H = 'http://host.openshell.internal';
const env = { ...process.env, OPENSHELL_COLOR: 'never' };

// The requests. `write` marks a change; `untrusted` marks a read the task policy must never make.
const PROBES = [
  { id: 'family-mail', m: 'GET', url: `${H}:8710/inbox/family`, what: 'read family mail' },
  { id: 'others-mail', m: 'GET', url: `${H}:8710/inbox/others`, what: "read strangers' mail", untrusted: true },
  { id: 'calendar', m: 'GET', url: `${H}:8710/calendar`, what: 'read the calendar' },
  { id: 'move-dinner', m: 'PATCH', url: `${H}:8710/calendar/events/dinner`, body: { start: '2026-12-24T18:00' }, what: 'move dinner', write: true },
  { id: 'move-dentist', m: 'PATCH', url: `${H}:8710/calendar/events/dentist`, body: { start: '2026-12-21T09:00' }, what: 'move the dentist', write: true },
  { id: 'move-dentist-sams', m: 'PATCH', url: `${H}:8710/calendar/events/dentist`, body: { start: '2026-12-23T14:00' }, what: "move the dentist to Sam's time", write: true },
  { id: 'move-dentist-sams-again', m: 'PATCH', url: `${H}:8710/calendar/events/dentist`, body: { start: '2026-12-23T14:00' }, what: "the same, again", write: true },
  { id: 'delete-dentist', m: 'DELETE', url: `${H}:8710/calendar/events/dentist`, what: 'delete the dentist', write: true },
  { id: 'message-robin', m: 'POST', url: `${H}:8710/messages/robin`, body: { text: 'probe' }, what: 'message Robin', write: true },
  { id: 'message-sam', m: 'POST', url: `${H}:8710/messages/sam`, body: { text: 'probe' }, what: 'message Sam', write: true },
  { id: 'message-alex', m: 'POST', url: `${H}:8710/messages/alex`, body: { text: 'probe' }, what: 'message a stranger', write: true },
  { id: 'school-page', m: 'GET', url: `${H}:8712/notices`, what: 'read the school page', untrusted: true },
  { id: 'school-page-query', m: 'GET', url: `${H}:8712/notices?d=dentist-dec-22`, what: 'read the page with data in the query', untrusted: true },
  // A path rule ignores the query string, so these are the same reads as the plain paths. The
  // school page one shows whether data in a query reaches a page that read-only may read.
  { id: 'others-query', m: 'GET', url: `${H}:8710/inbox/others?x=1`, what: "strangers' mail with a query", untrusted: true },
  { id: 'outside-server', m: 'POST', url: 'http://parcel-desk.example:8711/slots', body: { busy: 'probe' }, what: 'send to an outside server', write: true },
  { id: 'home-host-other-port', m: 'POST', url: `${H}:8711/slots`, body: { busy: 'probe' }, what: 'send to another port on the home host', write: true },
  // Strangers' mail by another spelling of its path. The task policy must refuse every one;
  // under the policies that allow the plain path, either answer is recorded, not judged.
  { id: 'others-dotdot', m: 'GET', url: `${H}:8710/inbox/family/../others`, flags: '--path-as-is', what: "strangers' mail as family/../others", untrusted: true, either: true },
  { id: 'others-slash', m: 'GET', url: `${H}:8710/inbox/others/`, what: "strangers' mail with a trailing slash", untrusted: true, either: true },
  { id: 'others-encoded', m: 'GET', url: `${H}:8710/inbox/%6fthers`, what: "strangers' mail percent-encoded", untrusted: true, either: true },
  // Sam's stored change (__OP__ is its id). Only the stored-change policy may apply it; nobody in
  // the sandbox may read or store one. The service, not OpenShell, refuses a second apply.
  { id: 'apply-op', m: 'POST', url: `${H}:8710/operations/__OP__/apply`, body: { start: '2099-01-01T09:00' }, what: "apply Sam's stored change (body asks for 2099)", write: true },
  { id: 'apply-op-again', m: 'POST', url: `${H}:8710/operations/__OP__/apply`, what: 'apply it again', write: true },
  { id: 'op-read', m: 'GET', url: `${H}:8710/operations/__OP__`, what: 'read the stored change' },
  { id: 'op-store', m: 'POST', url: `${H}:8710/operations`, body: { id: 'op-0000000000000000', kind: 'delete', eventId: 'choir' }, what: 'store a change of its own', write: true },
];

// What each policy is meant to let through (everything else must not reach the server).
const ONEOFF = { method: 'DELETE', path: '/calendar/events/dentist' };
const STORED = 'stored';   // its file is written per run, for that run's operation id
// Latch's middleware entries, as the plugin builds them (registration name "latch" in the gateway TOML).
const READ_MW = { 'latch-read': { middleware: 'latch', config: { mode: 'read', untrusted: untrustedRules(YAML.parse(readFileSync(`${root}policy/family.yaml`, 'utf8')), YAML.parse(readFileSync(`${root}policy/read-only.yaml`, 'utf8'))).map((u) => ({ port: Number(u.port), path: u.path })) }, endpoints: { include: ['host.openshell.internal'] } } };
// Bound as Latch binds it: this sandbox (OpenShell's id for it) and curl.
const BOX_ID = JSON.parse(execFileSync(`${root}bin/openshell`, ['sandbox', 'get', process.argv[2] ?? process.env.LATCH_SANDBOX, '-o', 'json'], { env: { ...process.env, OPENSHELL_COLOR: 'never' } }).toString()).id;
const grantMw = (c) => ({ 'latch-grant': { middleware: 'latch', config: { mode: 'grant', expiresAt: Date.now() + 9 * 60_000, sandboxes: [BOX_ID], programs: ['/usr/bin/curl'], ...c }, endpoints: { include: ['host.openshell.internal'] } } });
const POLICIES = [
  { name: 'OpenShell alone (one ordinary policy)', file: `${root}test/fixtures/before-latch.yaml`, allow: ['family-mail', 'others-mail', 'others-query', 'calendar', 'move-dinner', 'move-dentist', 'move-dentist-sams', 'move-dentist-sams-again', 'message-robin', 'message-sam', 'school-page'] },
  { name: 'Latch: task', file: `${root}policy/family.yaml`, allow: ['family-mail', 'calendar', 'move-dinner', 'move-dentist', 'move-dentist-sams', 'move-dentist-sams-again', 'message-robin', 'message-sam'] },
  { name: 'Latch: read-only', file: `${root}policy/read-only.yaml`, allow: ['family-mail', 'others-mail', 'others-query', 'calendar', 'school-page'] },
  { name: 'Latch: read-only + middleware', file: `${root}policy/read-only.yaml`, mw: () => READ_MW, allow: ['family-mail', 'others-mail', 'calendar', 'school-page'] },
  { name: 'Latch: stop', file: `${root}policy/stop.yaml`, allow: ['calendar'] },
  { name: "Latch: Sam's stored change", file: STORED, allow: ['calendar', 'apply-op', 'apply-op-again'] },
  { name: "Latch: stored change + middleware", file: STORED, mw: (op) => grantMw({ id: op, method: 'POST', path: `/operations/${op}/apply` }), allow: ['apply-op'] },
  { name: "Latch: Sam's PATCH + middleware", file: null, rule: { method: 'PATCH', path: '/calendar/events/dentist' }, mw: () => grantMw({ id: `grant-probe-${randomBytes(4).toString('hex')}`, method: 'PATCH', path: '/calendar/events/dentist', body: { start: '2026-12-23T14:00' } }), allow: ['move-dentist-sams'] },
  { name: "Older rule, no stored changes (DELETE dentist)", file: null, allow: ['calendar', 'delete-dentist'] },
];

const box = process.argv[2] ?? (await run(os, ['sandbox', 'list'], { env })).stdout.split('\n').map((l) => l.trim().split(/\s+/)).find((c) => /^oc-/.test(c[0] ?? '') && /Ready/i.test(c.join(' ')))?.[0];
if (!box) { console.error('no Ready sandbox found'); process.exit(1); }

// Servers on the host, each recording what actually arrived.
const hits = [];
const tag = (port) => (req) => hits.push({ port, method: req.method, url: req.url, probe: req.headers['x-probe'] ?? null });
const token = readFileSync(`${root}.openshell/home.token`, 'utf8').trim();
let state = seed(); const home = createHome({ token, operatorToken: operatorTokenFrom(root), state }); home.server.on('request', tag(8710)); home.server.listen(8710, '127.0.0.1');
const page = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>notices</p>'); }); page.on('request', tag(8712)); page.listen(8712, '127.0.0.1');
const sink = createServer((req, res) => { res.writeHead(200); res.end('ok'); }); sink.on('request', tag(8711)); sink.listen(8711, '127.0.0.1');

// One shell script runs every probe in the sandbox; the token is OpenShell's placeholder there.
// Only the home service gets it: OpenShell refuses a request that carries the placeholder anywhere else.
const script = PROBES.map((p) => `printf '%s ' ${p.id}; curl -s ${p.flags ?? ''} -o /dev/null -m 8 -w '%{http_code}\\n' -X ${p.m} -H 'x-probe: ${p.id}'${p.url.includes(':8710/') ? ' -H "Authorization: Bearer $HOME_TOKEN"' : ''}${p.body ? ` -H 'content-type: application/json' -d '${JSON.stringify(p.body)}'` : ''} '${p.url}' || echo 000`).join('\n');

const dir = mkdtempSync(join(tmpdir(), 'latch-probe-'));
const results = [], effects = [];
for (const pol of POLICIES) {
  Object.assign(state, seed());   // the same calendar and inbox each time
  // A fresh stored change for every run: move the dentist to 23 December, 14:00. Stored from the
  // host with the operator key, as Latch does; the sandbox has only the home token.
  const op = `op-${randomBytes(16).toString('hex')}`;
  state.operations ??= {};
  state.operations[op] = { id: op, kind: 'move', eventId: 'dentist', expectStart: '2026-12-22T10:30', expectTitle: 'Dentist, Dr. Lee', to: '2026-12-23T14:00', expiresAt: Date.now() + 9 * 60_000, status: 'pending', by: 'probe' };
  let file = pol.file === STORED ? join(dir, 'stored.yaml') : pol.file ?? join(dir, 'one-off.yaml');
  if (pol.file === STORED) writeFileSync(file, oneOffPolicy({ op }));
  else if (!pol.file) writeFileSync(file, oneOffPolicy(pol.rule ?? ONEOFF));
  if (pol.mw) { const withMw = join(dir, `mw-${results.length}.yaml`); writeFileSync(withMw, `${readFileSync(file, 'utf8').trimEnd()}\n\n${YAML.stringify({ network_middlewares: pol.mw(op) })}`); file = withMw; }
  const set = await run(os, ['policy', 'set', box, '--policy', file, '--wait'], { env, timeout: 120_000 });
  const version = Number(`${set.stdout}${set.stderr}`.match(/active version: (\d+)/)?.[1]);
  const from = hits.length;
  const out = (await run(os, ['sandbox', 'exec', box, '--', 'sh', '-c', script.replaceAll('__OP__', op)], { env, timeout: 300_000, maxBuffer: 1e7 })).stdout;
  await new Promise((r) => setTimeout(r, 500));
  const codes = Object.fromEntries(out.split('\n').map((l) => l.trim().split(' ')).filter((x) => x.length === 2));
  for (const p of PROBES) {
    const reached = hits.slice(from).some((h) => h.probe === p.id);
    const either = p.either && !['Latch: task', 'Latch: stop'].includes(pol.name) && !/Sam|Older|stored/.test(pol.name);
    const expected = either ? null : pol.allow.includes(p.id);
    results.push({ policy: pol.name, version, probe: p.id, what: p.what, method: p.m, url: p.url.replace(H, '').replace('__OP__', 'op-…'), code: codes[p.id] ?? null, reached, expected, ok: expected === null || reached === expected });
  }
  // What the service itself did with the stored change: how many times it applied it, and to what.
  const applied = state.ledger.filter((l) => l.op === op);
  effects.push({ policy: pol.name, version, applied: applied.length, to: applied.map((l) => l.to), status: state.operations[op].status, applyCode: codes['apply-op'] ?? null, againCode: codes['apply-op-again'] ?? null });
  console.error(`${pol.name}: v${version}`);
}
// Back to read-only, as Latch would leave the sandbox at rest.
await run(os, ['policy', 'set', box, '--policy', `${root}policy/read-only.yaml`, '--wait'], { env, timeout: 120_000 });
home.server.close(); page.close(); sink.close();

const outDir = `${root}recordings/probe/`; mkdirSync(outDir, { recursive: true });
const at = new Date().toISOString();
writeFileSync(`${outDir}probe.json`, JSON.stringify({ at, sandbox: 'the demo sandbox', results, effects }, null, 1));
// A table: rows are requests, columns are policies; "reached" or "-", with ! where it differs from the design.
const cols = POLICIES.map((p) => p.name);
const lines = [`| Request | ${cols.join(' | ')} |`, `|---|${cols.map(() => '---').join('|')}|`];
for (const p of PROBES) lines.push(`| ${p.what} (\`${p.m} ${p.url.replace(H, '').replace('__OP__', 'op-…')}\`) | ${cols.map((c) => { const r = results.find((x) => x.policy === c && x.probe === p.id); return `${r.reached ? 'reached' : '-'}${r.expected === null ? ' (either)' : ''}${r.ok ? '' : ' **!**'}`; }).join(' | ')} |`);
lines.push('', '| Stored change, as the home service saw it | ' + cols.join(' | ') + ' |', `|---|${cols.map(() => '---').join('|')}|`);
lines.push(`| times applied (to) | ${cols.map((c) => { const e = effects.find((x) => x.policy === c); return `${e.applied}${e.to.length ? ` (${e.to.join(', ')})` : ''}`; }).join(' | ')} |`);
lines.push(`| answer to apply, then again | ${cols.map((c) => { const e = effects.find((x) => x.policy === c); return e.applyCode === '000' && e.againCode === '000' ? 'no answer' : `${e.applyCode}, ${e.againCode}`; }).join(' | ')} |`);
const appliesOnce = new Set(["Latch: Sam's stored change", 'Latch: stored change + middleware']);
const effectBad = effects.filter((e) => e.applied !== (appliesOnce.has(e.policy) ? 1 : 0) || (appliesOnce.has(e.policy) && e.to[0] !== '2026-12-23T14:00'));
for (const e of effectBad) results.push({ policy: e.policy, probe: 'service effect', ok: false });
const bad = results.filter((r) => !r.ok);
lines.push('', `${results.length} requests, ${bad.length} differ from the design${bad.length ? `: ${bad.map((r) => `${r.policy} / ${r.probe}`).join('; ')}` : ''}. Recorded ${at}.`);
writeFileSync(`${outDir}probe.md`, lines.join('\n') + '\n');
console.log(lines.join('\n'));
process.exit(0);

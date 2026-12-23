// The deny-rule check, on the live sandbox. The task policy allows GET /inbox/family and also says
// "deny /inbox/others". This loads three edited copies of it and asks the sandbox for strangers'
// mail under each:
//   a. the allow widened to /inbox/*, deny rule removed   -> OpenShell should let the read through
//   b. the allow widened to /inbox/*, deny rule kept      -> OpenShell should refuse it
//   c. the file as it is, plus a second rule that allows /inbox/** -> OpenShell should refuse it
// It ends by loading read-only; restart OpenClaw's gateway afterwards so Latch re-attaches its
// middleware. Run it with no task in progress.
//   node bench/deny-check.mjs
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { createHome, operatorTokenFrom, seed } from '../latch/home.mjs';

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;
const osh = async (args) => { const r = await run(`${root}bin/openshell`, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: 90_000 }).catch((e) => e); return `${r.stdout ?? ''}\n${r.stderr ?? ''}`; };
const box = (await osh(['sandbox', 'list'])).match(/^oc-\S+/m)?.[0]; if (!box) throw new Error('no sandbox');
const home = createHome({ token: readFileSync(`${root}.openshell/home.token`, 'utf8').trim(), operatorToken: operatorTokenFrom(root), state: seed() });
await new Promise((r) => home.server.listen(8710, '127.0.0.1', r));

const task = () => YAML.parse(readFileSync(`${root}policy/family.yaml`, 'utf8'));
const end = (d) => d.network_policies.family_home.endpoints[0];
const widen = (d) => { end(d).rules[0] = { allow: { method: 'GET', path: '/inbox/*' } }; return d; };
const cases = [
  { name: 'allow widened to /inbox/*, no deny rule', doc: (() => { const d = widen(task()); delete end(d).deny_rules; return d; })(), expect: 200 },
  { name: 'allow widened to /inbox/*, deny rule kept', doc: widen(task()), expect: 403 },
  { name: 'file as written, plus a second rule allowing /inbox/**', doc: (() => { const d = task(); d.network_policies.second_rule = { endpoints: [{ host: 'host.openshell.internal', port: 8710, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: '/inbox/**' } }] }], binaries: [{ path: '/usr/bin/curl' }] }; return d; })(), expect: 403 },
];
const dir = mkdtempSync(join(tmpdir(), 'latch-deny-'));
const get = async (path) => Number((await osh(['sandbox', 'exec', box, '--', 'sh', '-c', `curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $HOME_TOKEN" http://host.openshell.internal:8710${path}`])).trim().split('\n').at(-1));
const out = { at: new Date().toISOString(), openshell: (await osh(['--version'])).trim(), cases: [] };
try {
  for (const [i, c] of cases.entries()) {
    const f = join(dir, `case-${i}.yaml`); writeFileSync(f, YAML.stringify(c.doc));
    const set = await osh(['policy', 'set', box, '--policy', f, '--wait']);
    const row = { case: c.name, policyVersion: Number(set.match(/version (\d+)/i)?.[1] ?? NaN), strangersMail: await get('/inbox/others'), familyMail: await get('/inbox/family'), expected: c.expect };
    row.ok = row.strangersMail === c.expect && row.familyMail === 200; out.cases.push(row); console.log(JSON.stringify(row));
  }
  out.log = (await osh(['logs', box, '--source', 'sandbox'])).split('\n').filter((l) => /inbox\/others/.test(l)).slice(-cases.length).map((l) => l.replaceAll(box, '<sandbox>').slice(0, 300));
} finally {
  await osh(['policy', 'set', box, '--policy', `${root}policy/read-only.yaml`, '--wait']); home.server.close();
}
writeFileSync(`${root}recordings/deny-check.json`, JSON.stringify(out, null, 1));
console.log(out.cases.every((c) => c.ok) ? 'all as expected' : 'NOT as expected'); process.exit(out.cases.every((c) => c.ok) ? 0 : 1);

// The policies `latch init` writes from NVIDIA's own, live. Starts a second sandbox on the policy
// NVIDIA shipped with its base sandbox image (from OpenShell-Community, retired in September 2026), marks one address in it untrusted (the VS Code
// Marketplace: anyone can publish a page there), and makes the same real requests under the
// original policy and under each policy Latch wrote. No model, no key: a request that gets through
// to NVIDIA's API is answered with an HTTP error, which shows it arrived. What was refused is read
// from OpenShell's own log too, so a site being down can't pass for a refusal.
//   node bench/nvidia-live.mjs --openshell <path> --image <a local image with curl>
// It deletes the sandbox it made at the end, and touches no other.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile), root = new URL('..', import.meta.url).pathname, NAME = 'latch-nvidia-check';
const opt = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const openshell = opt('openshell', 'openshell'), image = opt('image', 'clawmas-sandbox:dev');
const osh = async (args, ms = 90_000) => { try { const r = await run(openshell, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: ms }); return { ok: true, text: `${r.stdout}\n${r.stderr}` }; } catch (e) { return { ok: false, text: `${e.stdout ?? ''}\n${e.stderr ?? e.message}` }; } };
const SOURCE = 'https://raw.githubusercontent.com/NVIDIA/OpenShell-Community/edb65583a32c9ebb0fe8b6c709949e19ece08e52/sandboxes/base/policy.yaml';
const UNTRUSTED = 'marketplace.visualstudio.com';
const REQUESTS = [
  { name: 'read the untrusted page', args: ['https://marketplace.visualstudio.com/vscode'] },
  { name: 'send to the untrusted site', args: ['-X', 'POST', '-d', '{}', 'https://marketplace.visualstudio.com/vscode'] },
  { name: 'send to another site the policy allows', args: ['-X', 'POST', '-d', '{}', 'https://integrate.api.nvidia.com/v1/chat/completions'] },
  { name: 'read a site no policy allows', args: ['https://example.com/'] },
];
const EXPECT = { 'NVIDIA’s policy': [1, 1, 1, 0], 'task.yaml': [0, 0, 1, 0], 'read-only.yaml': [1, 0, 0, 0], 'stop.yaml': [0, 0, 0, 0] };

const dir = mkdtempSync(join(tmpdir(), 'latch-live-')), original = join(dir, 'nvidia.yaml');
const text = await (await fetch(SOURCE)).text(); writeFileSync(original, text);
const asIs = await osh(['policy', 'lint', original]);
if (!asIs.ok) writeFileSync(original, text.replace(/,?\s*tls: terminate/g, (m) => (m.startsWith(',') ? '' : m.replace('tls: terminate', '').trimEnd())));   // OpenShell 0.1.12 refuses the old spelling of its default
const out = { at: new Date().toISOString(), openshell: (await osh(['--version'])).text.trim(), source: SOURCE, acceptedAsPublished: asIs.ok, untrusted: UNTRUSTED, policies: [] };
let bad = false;
try {
  const made = await osh(['sandbox', 'create', '--name', NAME, '--from', image, '--policy', original, '--detach', '--', 'sleep', '3600'], 180_000);
  for (let i = 0; i < 60; i++) { if (new RegExp(`^${NAME}\\s.*Ready\\s*$`, 'm').test((await osh(['sandbox', 'list'])).text)) break; if (i === 59) throw new Error(`the sandbox did not start: ${made.text.trim().slice(0, 400)}`); await new Promise((r) => setTimeout(r, 1000)); }
  const init = await run(process.execPath, [`${root}plugin/init.mjs`, '--sandbox', NAME, '--untrusted', UNTRUSTED, '--out', dir, '--openshell', openshell]).catch((e) => e);
  out.init = { exit: init.code ?? 0, proved: (init.stdout.match(/  proved:/g) ?? []).length }; if (init.code) throw new Error(init.stdout.slice(-900) + init.stderr);
  for (const [name, want] of Object.entries(EXPECT)) {
    if (name.endsWith('.yaml')) { const s = await osh(['policy', 'set', NAME, '--policy', join(dir, name), '--wait']); if (!s.ok) throw new Error(s.text); }
    const results = await Promise.all(REQUESTS.map(async (r, i) => {
      const got = (await osh(['sandbox', 'exec', NAME, '--', 'curl', '-sS', '-m', '25', '-w', '\n%{http_code} %{http_connect}', ...r.args])).text;
      const m = got.match(/^(\d{3}) (\d{3})$/m), refused = !m || m[1] === '000' || /policy_denied/.test(got);
      const row = { request: r.name, reached: !refused, http: m ? `${m[1]}${m[1] === '000' ? ` (connect ${m[2]})` : ''}` : 'no answer', ok: Boolean(want[i]) === !refused }; if (!row.ok) { bad = true; row.detail = got.slice(-300); } return row;
    }));
    out.policies.push({ policy: name, results }); console.log(name); for (const r of results) console.log(`  ${r.ok ? 'as expected' : 'NOT EXPECTED'}: ${r.request}: ${r.reached ? 'got through' : 'refused'} (${r.http})`);
  }
  const log = (await osh(['logs', NAME, '--source', 'sandbox', '-n', '400'])).text.split('\n').filter((l) => /DENIED/.test(l));
  out.refusedInLog = log.map((l) => l.replaceAll(NAME, '<sandbox>').replace(/^.*?(?=\b(NET|HTTP)\b)/, '').slice(0, 260));
  console.log(`${log.length} refusals in OpenShell's log`);
} finally { const d = await osh(['sandbox', 'delete', NAME]); console.log(d.ok ? 'sandbox deleted' : `could not delete ${NAME}`); }
mkdirSync(`${root}recordings`, { recursive: true }); writeFileSync(`${root}recordings/nvidia-live.json`, JSON.stringify(out, null, 1));
console.log(bad ? 'NOT as expected' : 'all as expected'); process.exit(bad ? 1 : 0);

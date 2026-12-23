// Does `latch init` work on policies we didn't write? It takes every file with network rules
// (`network_policies`) in NVIDIA's OpenShell and OpenShell-Community repos, at a fixed commit, and for every address in each one, asks: if this
// address were the untrusted one, does Latch write three policies that OpenShell's linter accepts
// and OpenShell's prover proves? Policy files only: no sandbox is started and nothing is switched.
//
//   node bench/nvidia-policies.mjs [--openshell <path>]     needs the openshell and openshell-prover commands
//
// Anything but a full pass is recorded with the reason `latch init` gave when it stopped.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { rulesOf } from '../plugin/lib/init-policies.mjs';

const SOURCES = [
  { repo: 'NVIDIA/OpenShell-Community', commit: 'edb65583a32c9ebb0fe8b6c709949e19ece08e52', files: [
    'sandboxes/base/policy.yaml',
    'sandboxes/droid/policy.yaml',
    'sandboxes/gemini/policy.yaml',
    'sandboxes/ollama/policy.yaml',
    'sandboxes/pi/policy.yaml',
  ] },
  { repo: 'NVIDIA/OpenShell', commit: '2c0083a877075196ca1a63af913070c9fdb5cf5b', files: [
    '.agents/agents/gator/evals/policy.yaml',
    '.agents/agents/gator/policy.yaml',
    'crates/openshell-policy/testdata/mcp-version-profiles.yaml',
    'crates/openshell-prover-cli/tests/fixtures/candidate-ipv6.yaml',
    'crates/openshell-prover-cli/tests/fixtures/candidate-underscore-host.yaml',
    'crates/openshell-prover-cli/tests/fixtures/candidate-unicode-network-selector.yaml',
    'crates/openshell-prover/testdata/policy.yaml',
    'crates/openshell-supervisor-network/testdata/sandbox-policy.yaml',
    'examples/agent-driven-policy-management/policy.template.yaml',
    'examples/governance-interceptor/policy.yaml',
    'examples/istio-sidecar/verification-policy.yaml',
    'examples/jupyter-sandbox/policy.yaml',
    'examples/local-inference/sandbox-policy.yaml',
    'examples/multi-agent-notepad/policy.template.yaml',
    'examples/policy-advisor/sandbox-policy.yaml',
    'examples/sandbox-policy-quickstart/policy.yaml',
    'examples/supervisor-middleware-content-guard/policy.yaml',
    'examples/transparent-tcp-redis/policy.yaml',
  ] },
];

const i = process.argv.indexOf('--openshell'), openshell = i > 0 ? process.argv[i + 1] : 'openshell';
const root = new URL('..', import.meta.url).pathname, init = `${root}plugin/init.mjs`, dir = mkdtempSync(join(tmpdir(), 'latch-nvidia-'));
const jobs = [], files = [];
await Promise.all(SOURCES.flatMap((s) => s.files.map(async (path) => {
  const r = await fetch(`https://raw.githubusercontent.com/${s.repo}/${s.commit}/${path}`); if (!r.ok) throw new Error(`${path}: ${r.status}`);
  const text = await r.text(), name = `${s.repo.split('/')[1]}/${path}`, where = [...new Set(rulesOf(YAML.parse(text)).map((x) => x.where))];
  const file = join(dir, name.replace(/\W+/g, '_') + '.yaml'); writeFileSync(file, text);
  if (where.length) files.push(name); for (const host of where) jobs.push({ policy: name, file, host });
})));
jobs.sort((a, b) => a.policy.localeCompare(b.policy) || a.host.localeCompare(b.host));
const one = (j) => new Promise((ok) => {
  execFile(process.execPath, [init, '--from', j.file, '--untrusted', j.host, '--out', mkdtempSync(join(dir, 'out-')), '--openshell', openshell], { timeout: 60_000 }, (err, out, bad) => {
    const said = `${out}\n${bad}`.split('\n').map((l) => l.trim());
    j.row = { policy: j.policy, untrusted: j.host, ok: !err, proved: said.filter((l) => l.startsWith('proved:')).length, ...(err ? { stopped: (said.find((l) => /^NOT PROVED|^latch init:|linter rejected/.test(l)) ?? 'no reason given').replaceAll(dir, '') } : {}) }; ok();
  });
});
const queue = [...jobs]; await Promise.all(Array.from({ length: 5 }, async () => { for (let j; (j = queue.shift());) await one(j); }));
const rows = jobs.map((j) => j.row), good = rows.filter((r) => r.ok);
mkdirSync(`${root}recordings`, { recursive: true });
writeFileSync(`${root}recordings/nvidia-policies.json`, JSON.stringify({ sources: SOURCES.map(({ repo, commit }) => ({ repo, commit })), policies: files.length, addresses: rows.length, passed: good.length, proofs: good.reduce((n, r) => n + r.proved, 0), rows }, null, 1));
for (const f of files.sort()) { const r = rows.filter((x) => x.policy === f); console.log(`${String(r.filter((x) => x.ok).length).padStart(3)} of ${String(r.length).padStart(3)}  ${f}`); }
console.log(`\n${good.length} of ${rows.length} addresses in ${files.length} policies: three policies written, linted and proved.`);
for (const r of rows.filter((x) => !x.ok)) console.log(`  stopped: ${r.untrusted}: ${r.stopped.slice(0, 200)}`);

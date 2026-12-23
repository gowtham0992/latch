// Does `latch init` work on policies we didn't write? It takes NVIDIA's own, at fixed commits:
//   - NemoClaw's network presets: what NVIDIA gives people who run OpenClaw in OpenShell today;
//   - every file with network rules (`network_policies`) in the OpenShell repo;
//   - the five sandbox images' policies in OpenShell-Community, which NVIDIA retired in September
//     2026. They are long and messy, so they stay in as a stress test, counted on their own.
// For every address in each one it asks: if this address were the untrusted one, does Latch write
// three policies that OpenShell's linter accepts and OpenShell's prover proves, and does it write
// the guard's one policy? Policy files only: no sandbox is started and nothing is switched.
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
  { repo: 'NVIDIA/NemoClaw', commit: '94168c9c6990f91665ba99d1dc667c0280d263b6', files: ['brave', 'github', 'huggingface', 'npm', 'public-reference', 'pypi', 'weather'].map((n) => `crates/nemoclaw-authoring/src/network_presets/${n}.yaml`) },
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
  { repo: 'NVIDIA/OpenShell-Community', retired: true, commit: 'edb65583a32c9ebb0fe8b6c709949e19ece08e52', files: [
    'sandboxes/base/policy.yaml',
    'sandboxes/droid/policy.yaml',
    'sandboxes/gemini/policy.yaml',
    'sandboxes/ollama/policy.yaml',
    'sandboxes/pi/policy.yaml',
  ] },
];

const i = process.argv.indexOf('--openshell'), openshell = i > 0 ? process.argv[i + 1] : 'openshell';
const root = new URL('..', import.meta.url).pathname, init = `${root}plugin/init.mjs`, dir = mkdtempSync(join(tmpdir(), 'latch-nvidia-'));
const jobs = [], files = [];
await Promise.all(SOURCES.flatMap((s) => s.files.map(async (path) => {
  const r = await fetch(`https://raw.githubusercontent.com/${s.repo}/${s.commit}/${path}`); if (!r.ok) throw new Error(`${path}: ${r.status}`);
  const name = `${s.repo.split('/')[1]}/${path}`, doc = YAML.parse(await r.text());
  // A NemoClaw preset is one entry of a policy, under `grant`.
  const policy = doc.grant ? { version: 1, network_policies: { [path.match(/([\w-]+)\.yaml$/)[1]]: doc.grant } } : doc, where = [...new Set(rulesOf(policy).map((x) => x.where))];
  const file = join(dir, name.replace(/\W+/g, '_') + '.yaml'); writeFileSync(file, YAML.stringify(policy));
  if (where.length) files.push({ name, repo: s.repo }); for (const host of where) jobs.push({ policy: name, repo: s.repo, file, host });
})));
jobs.sort((a, b) => a.policy.localeCompare(b.policy) || a.host.localeCompare(b.host));
const run = (j, more) => new Promise((ok) => {
  execFile(process.execPath, [init, '--from', j.file, '--untrusted', j.host, '--out', mkdtempSync(join(dir, 'out-')), '--openshell', openshell, ...more], { timeout: 60_000 }, (err, out, bad) => {
    const said = `${out}\n${bad}`.split('\n').map((l) => l.trim());
    ok({ ok: !err, proved: said.filter((l) => l.startsWith('proved:')).length, ...(err ? { stopped: (said.find((l) => /^NOT PROVED|^latch init:|linter rejected/.test(l)) ?? 'no reason given').replaceAll(dir, '').slice(0, 300) } : {}) });
  });
});
const one = async (j) => { const [split, guard] = await Promise.all([run(j, []), run(j, ['--guard', 'latch'])]); j.row = { policy: j.policy, untrusted: j.host, ...split, guard: guard.ok, ...(guard.ok ? {} : { guardStopped: guard.stopped }) }; };
const queue = [...jobs]; await Promise.all(Array.from({ length: 5 }, async () => { for (let j; (j = queue.shift());) await one(j); }));
const total = (repos) => { const r = jobs.filter((j) => repos.includes(j.repo)).map((j) => j.row), good = r.filter((x) => x.ok); return { policies: files.filter((f) => repos.includes(f.repo)).length, addresses: r.length, passed: good.length, proofs: good.reduce((n, x) => n + x.proved, 0), guard: r.filter((x) => x.guard).length }; };
const rows = jobs.map((j) => j.row), sources = SOURCES.map(({ repo, commit, retired }) => ({ repo, commit, ...(retired ? { retired } : {}), ...total([repo]) })), now = total(SOURCES.filter((s) => !s.retired).map((s) => s.repo));
mkdirSync(`${root}recordings`, { recursive: true });
writeFileSync(`${root}recordings/nvidia-policies.json`, JSON.stringify({ inUse: now, sources, rows }, null, 1));
for (const { name } of files.sort((a, b) => a.name.localeCompare(b.name))) { const r = rows.filter((x) => x.policy === name); console.log(`${String(r.filter((x) => x.ok).length).padStart(3)} of ${String(r.length).padStart(3)}  guard ${String(r.filter((x) => x.guard).length).padStart(3)}  ${name}`); }
for (const s of [...sources, { repo: 'Repos in use', ...now }]) console.log(`\n${s.repo}${s.retired ? ' (retired)' : ''}: ${s.passed} of ${s.addresses} addresses in ${s.policies} policies: three policies written, linted and proved (${s.proofs} proofs). Guard: ${s.guard} written and linted.`);
for (const r of rows.filter((x) => !x.ok || !x.guard)) console.log(`  ${r.policy.split('/').slice(-2).join('/')} ${r.untrusted}: ${r.stopped ? `stopped: ${r.stopped.slice(0, 170)}` : 'three policies ok'}${r.guard ? '' : ` | guard: ${r.guardStopped.slice(0, 170)}`}`);

#!/usr/bin/env node
// latch init: writes Latch's three policies from the policy your OpenShell sandbox already runs.
//
//   node plugin/init.mjs                         reads the live policy of your sandbox and asks
//   node plugin/init.mjs --untrusted 2,3         no question: rules 2 and 3 are untrusted (a host works too)
//   node plugin/init.mjs --from my-policy.yaml   start from a policy file instead of the sandbox
//   node plugin/init.mjs --guard latch            one policy for Latch's middleware instead of three (any agent, no plugin);
//                                                --always <host> for the agent's own model, --queries to allow ?query after a read
//   options: --sandbox <name>  --out <folder> (default ./latch-policies)  --openshell <path>  --force  --apply
//
// It changes nothing in OpenShell or OpenClaw: it writes three files, checks them with OpenShell's
// own linter, and prints the settings to give Latch.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import YAML from 'yaml';
import { guardPolicy, pick, pickForGuard, rulesOf, splitPolicy, yamlOf } from './lib/init-policies.mjs';
import { proveSetup } from './lib/prove.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const has = (name) => args.includes(`--${name}`);
if (has('help') || has('h')) { console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 11).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }

const openshell = opt('openshell') ?? 'openshell';
const sh = (a) => execFileSync(openshell, a, { encoding: 'utf8', env: { ...process.env, OPENSHELL_COLOR: 'never' }, stdio: ['ignore', 'pipe', 'pipe'] });
const out = resolve(opt('out') ?? 'latch-policies');
const fail = (msg) => { console.error(`latch init: ${msg}`); process.exit(1); };

let doc, source;
if (opt('from')) { source = opt('from'); doc = YAML.parse(readFileSync(source, 'utf8')); }
else {
  let box = opt('sandbox');
  try { box ??= sh(['sandbox', 'list']).split('\n').slice(1).map((l) => l.trim().split(/\s+/)).find((w) => w[0] && w.at(-1) === 'Ready')?.[0]; } catch (err) { fail(`could not ask OpenShell for your sandboxes (${err.message.split('\n')[0]}). Pass --from <policy.yaml> instead.`); }
  if (!box) fail('found no sandbox. Pass --sandbox <name>, or --from <policy.yaml>.');
  try { const live = JSON.parse(sh(['policy', 'get', box, '--full', '-o', 'json'])); doc = live.policy; source = `sandbox ${box} (policy v${live.active_version ?? live.version})`; }
  catch (err) { fail(`could not read the live policy of ${box}: ${err.message.split('\n')[0]}`); }
}
// The live policy names each entry inside it too; an authored policy doesn't.
for (const p of Object.values(doc?.network_policies ?? {})) delete p?.name;

const rules = rulesOf(doc);
// Credential provider rules: OpenShell adds them under every policy, so Latch can't switch them off.
const providers = Object.entries(doc?.network_policies ?? {}).filter(([n]) => /^_provider_/.test(n)).flatMap(([, p]) => (p?.endpoints ?? []).flatMap((e) => (Array.isArray(e.rules) ? e.rules.map((r) => `${String(r?.allow?.method ?? '*').toUpperCase()} ${e.host}:${e.port}${r?.allow?.path ?? ''}`) : [`ANY ${e.host}:${e.port}`])));
if (!rules.length) fail(`${source} allows no network requests, so there is nothing to split.`);
console.log(`Your sandbox's policy, from ${source}, allows:\n`);
for (const r of rules) console.log(`  ${String(r.n).padStart(2)}. ${r.text}${r.read ? '' : r.whole ? '   (anything)' : '   (a change)'}`);

let picked = opt('untrusted');
if (picked === undefined) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  picked = await rl.question('\nWhich of these reads come from people or places you don\'t trust (other people\'s email, web pages, shared files)?\nNumbers or hosts, separated by commas: ');
  rl.close();
}
if (has('guard')) {
  // One policy, no switching: OpenShell asks Latch's middleware about each request.
  const file = join(out, 'guarded.yaml'); let g;
  try { const p = pickForGuard(rules, String(picked).split(/[\s,]+/).filter(Boolean)); g = guardPolicy(doc, p.untrusted, { parts: p.parts, always: String(opt('always') ?? '').split(/[\s,]+/).filter(Boolean), name: /^[\w-]+$/.test(opt('guard') ?? '') ? opt('guard') : 'latch', queries: has('queries') }); } catch (err) { fail(err.message); }
  if (!has('force') && existsSync(file)) fail(`${file} already exists. Use --force to replace it, or --out <folder>.`);
  mkdirSync(out, { recursive: true }); writeFileSync(file, yamlOf('guard', g.policy));
  try { sh(['policy', 'lint', file]); } catch (err) { fail(`OpenShell's linter rejected ${file}:\n${`${err.stdout ?? ''}${err.stderr ?? ''}`.trim() || err.message}`); }
  console.log(`\nWrote ${file}, and OpenShell's linter accepts it.\nUntrusted: ${g.untrusted.map((u) => `${u.host}${u.port ? `:${u.port}` : ''}${u.path ?? ''}`).join(', ')}. After the first read there, every change from the sandbox is refused until you run \`latch reset\`.`);
  if (g.opened.length) console.log(`Note: ${g.opened.join(', ')} had no protocol, so OpenShell couldn't look inside. They are plain HTTP (protocol: rest) now, or Latch couldn't see a change there.`);
  console.log(`\nTo use it, with Latch's middleware running and registered (SETUP.md, "The guard"):\n\n  openshell policy set ${opt('sandbox') ?? '<sandbox>'} --policy ${file} --wait`);
  process.exit(0);
}

let untrusted, split;
try { const p = pick(rules, String(picked).split(/[\s,]+/).filter(Boolean)); untrusted = p.untrusted; split = splitPolicy(doc, untrusted, p.drop); } catch (err) { fail(err.message); }

const files = { task: join(out, 'task.yaml'), read: join(out, 'read-only.yaml'), stop: join(out, 'stop.yaml') };
if (!has('force')) for (const f of Object.values(files)) if (existsSync(f)) fail(`${f} already exists. Use --force to replace it, or --out <folder>.`);
mkdirSync(out, { recursive: true });
for (const [k, f] of Object.entries(files)) writeFileSync(f, yamlOf(k, split[k]));

// OpenShell's own linter, on all three.
let linted = true;
for (const f of Object.values(files)) {
  try { sh(['policy', 'lint', f]); } catch (err) { linted = false; console.error(`\nOpenShell's linter rejected ${f}:\n${`${err.stdout ?? ''}${err.stderr ?? ''}`.trim() || err.message}`); }
}

// OpenShell's prover, if it is installed: Latch's promise on the files just written.
const prover = opt('prover') ?? 'openshell-prover';
let proofs = null;
try { execFileSync(prover, ['--version'], { stdio: 'ignore' }); proofs = await proveSetup(prover, { task: readFileSync(files.task, 'utf8'), read: readFileSync(files.read, 'utf8'), stop: readFileSync(files.stop, 'utf8') }); }
catch { console.log(`\n${prover} is not installed, so these policies are linted but not proved.`); }
if (proofs) {
  console.log("\nOpenShell's prover:");
  for (const p of proofs) console.log(`  ${p.ok ? 'proved' : 'NOT PROVED'}: ${p.name}${p.ok ? '' : ` (${p.result}${p.detail ? `: ${p.detail}` : ''})`}`);
  if (proofs.some((p) => !p.ok)) linted = false;
}
const bad = rules.filter((r) => untrusted.includes(r.n));
console.log(`\nWrote ${files.task}, ${files.read} and ${files.stop}${linted ? ', and OpenShell\'s linter accepts all three' : ''}.`);
console.log(bad.length ? `Untrusted: ${bad.map((r) => r.text).join(', ')}. The task policy can't read ${bad.length === 1 ? 'it' : 'them'}; read-only can, and changes nothing.` : '');
for (const w of split.warnings) console.log(`Note: ${w}`);
if (providers.length) console.log(`Note: a credential provider also allows ${providers.join(', ')} under every policy, including read-only and stop. Latch can't switch that off.${providers.some((p) => !/^(GET|HEAD) /.test(p)) ? ' One of these can change something: give that provider read-only rules, or Latch\'s read-back will refuse every switch.' : ''}`);
const settings = [['plugins.entries.latch.config.taskPolicy', files.task], ['plugins.entries.latch.config.readOnlyPolicy', files.read], ['plugins.entries.latch.config.stopPolicy', files.stop], ['plugins.entries.memory-core.config.dreaming.enabled', 'false']];
if (has('apply') && linted) {
  // Run by `openclaw latch init --apply`: the same openclaw, so the same profile.
  const oc = process.env.LATCH_OPENCLAW;
  if (!oc) fail('--apply works from `openclaw latch init`; here, run the config lines yourself.');
  for (const [k, v] of settings) execFileSync(process.execPath, [oc, 'config', 'set', k, v], { stdio: ['ignore', 'ignore', 'inherit'] });
  console.log('\nSaved in OpenClaw\'s settings, and turned off OpenClaw\'s dreaming, which could carry a stranger\'s words into a later task.\nRestart the gateway to start Latch: openclaw gateway restart');
} else console.log(`\nGive them to Latch (this changes OpenClaw's settings, so run it when no task is going), or run this again with --apply:\n\n${settings.map(([k, v]) => `  openclaw config set ${k} "${v}"`).join('\n')}`);
if (bad.length) console.log(`\nOptional: names for receipts, for example\n  openclaw config set plugins.entries.latch.config.labels '${JSON.stringify(bad.map((r) => ({ url: `${/:443$/.test(r.where) ? `https://${r.where.replace(/:443$/, '')}` : `http://${r.where.replace(/:80$/, '')}`}${r.path.replace(/\*.*$/, '')}`, label: 'a name for this source' })))}'`);
if (!linted) process.exit(1);

#!/usr/bin/env node
// Latch from a terminal, for any agent in an OpenShell sandbox. (Inside OpenClaw, `openclaw latch`
// has the same check and init.)
//
//   latch demo                       see it work on your own OpenShell in a minute: no model, no account (--help)
//   latch check                      what could a stranger's text do in your sandboxes? changes nothing
//   latch check --from <file>        the same for a policy file or a NemoClaw preset; exits 1 on a finding, for CI
//   latch init                       writes policies from the one your sandbox runs (--help for options)
//   latch setup                      a certificate and gateway settings for Latch's middleware (--help)
//   latch serve                      runs the middleware
//   latch status                     which sandboxes have changes off, and what they read
//   latch reset <sandbox>            turns changes back on; start the agent on a new chat first
//   options: --openshell <path>  --guard-file <file>  --json
import { execFile, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkAll, findings, readySandboxes, reportText } from './lib/check.mjs';
import { policyIn } from './lib/policy-in.mjs';
import { GUARD_FILE, guardState } from './lib/guard.mjs';

const [cmd, ...args] = process.argv.slice(2), at = (f) => fileURLToPath(new URL(f, import.meta.url));
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const openshell = opt('openshell') ?? 'openshell', guard = guardState(opt('guard-file') ?? GUARD_FILE);
const sh = (a) => new Promise((ok, bad) => execFile(openshell, a, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: 60_000, maxBuffer: 2e7 }, (e, out, err) => (e ? bad(new Error(String(err || e.message).trim())) : ok(out))));
const idOf = async (box) => { const m = /"id"\s*:\s*"([0-9a-f-]{36})"/.exec(await sh(['sandbox', 'get', box, '-o', 'json'])); if (!m) throw new Error(`OpenShell gave no id for ${box}`); return m[1]; };
const readPolicy = (f) => { try { return readFileSync(f, 'utf8'); } catch { throw new Error(`can't read ${f}`); } };
const pass = (file) => { process.exitCode = spawnSync(process.execPath, [at(file), ...args], { stdio: 'inherit' }).status ?? 1; };

try {
  if (cmd === 'init') pass('./init.mjs');
  else if (cmd === 'demo') pass('./demo.mjs');
  else if (cmd === 'setup') pass('./setup.mjs');
  else if (cmd === 'serve') pass('./serve.mjs');
  else if (cmd === 'check') { const f = opt('from') ? findings({ box: opt('from'), policy: policyIn(readPolicy(opt('from'))) }) : await checkAll({ sh, sandbox: opt('sandbox') }); console.log(args.includes('--json') ? JSON.stringify(f, null, 1) : reportText(f)); process.exitCode = f.some((x) => x.severity !== 'info') ? 1 : 0; }
  else if (cmd === 'status') {
    const boxes = readySandboxes(await sh(['sandbox', 'list'])), rows = await Promise.all(boxes.map(async (b) => ({ sandbox: b, off: guard.get(await idOf(b)) })));
    if (args.includes('--json')) console.log(JSON.stringify(rows, null, 1));
    else for (const { sandbox, off } of rows) console.log(off ? `${sandbox}: changes OFF since ${off.at}, when it read ${off.host}${off.path}. ${off.refused} refused since${off.last ? `, last: ${off.last}` : ''}.` : `${sandbox}: nothing untrusted read; changes are as its policy says.`);
  } else if (cmd === 'reset') {
    const box = args.find((a, i) => !a.startsWith('--') && !['--openshell', '--guard-file'].includes(args[i - 1])); if (!box) throw new Error('which sandbox? latch reset <sandbox>');
    const had = guard.clear(await idOf(box));
    console.log(had ? `Changes are back on for ${box}. It had read ${had.host}${had.path} at ${had.at}.\nIf the agent is still on the same chat, or saved what it read, a stranger's words can still steer it. Start a new chat before you give it work.` : `${box} had nothing to reset.`);
  } else { console.log(readFileSync(at('./latch.mjs'), 'utf8').split('\n').slice(1, 13).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exitCode = cmd && !['help', '--help', '-h'].includes(cmd) ? 2 : 0; }
} catch (err) { console.error(`latch: ${err.message.split('\n')[0]}`); process.exitCode = 1; }

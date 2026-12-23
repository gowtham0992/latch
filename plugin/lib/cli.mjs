// The `openclaw latch` commands and Latch's part of `openclaw security audit`. Registered in every
// load mode; nothing here runs until the command does.
import { execFile, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { checkAll, findings, reportText } from './check.mjs';
import { policyIn } from './policy-in.mjs';
import { rulesOf } from './init-policies.mjs';

const shell = (bin) => (args) => new Promise((ok, bad) => execFile(bin, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: 60_000, maxBuffer: 2e7 }, (err, stdout, stderr) => (err ? bad(new Error(String(stderr || err.message).trim())) : ok(stdout))));
export const isSetUp = (cfg) => Boolean(cfg?.readOnlyPolicy && cfg?.taskPolicy);

// The reads Latch keeps out of a task: in the read-only policy and not in the task policy.
export function untrustedReads(cfg) {
  if (!isSetUp(cfg)) return [];
  const rules = (f) => rulesOf(YAML.parse(readFileSync(f, 'utf8'))).flatMap((r) => (r.method === '*' ? ['GET', 'HEAD'].map((m) => `${m} ${r.where}${r.path}`) : [r.text])), task = new Set(rules(cfg.taskPolicy));
  return rules(cfg.readOnlyPolicy).filter((t) => !task.has(t));
}
const checkWith = (cfg, sandbox) => checkAll({ sh: shell(cfg.openshell ?? 'openshell'), configured: isSetUp(cfg), sandbox, untrusted: untrustedReads(cfg) });

export function registerCommands(api) {
  const cfg = () => api.pluginConfig ?? {};
  const check = (sandbox) => checkWith(cfg(), sandbox);
  api.registerCli?.(({ program }) => {
    const latch = program.command('latch').description('Keep a stranger\'s text from turning into an action');
    latch.command('check').description('Check your OpenShell sandboxes, and change nothing').option('--json', 'print the findings as JSON').option('--sandbox <name>', 'check one sandbox').option('--from <file>', 'check a policy file or a NemoClaw preset instead')
      .action(async (o) => { const f = o.from ? findings({ box: o.from, policy: policyIn(readFileSync(o.from, 'utf8')) }) : await check(o.sandbox); console.log(o.json ? JSON.stringify(f, null, 1) : reportText(f)); process.exitCode = f.some((x) => x.severity === 'critical' || x.severity === 'warn') ? 1 : 0; });
    latch.command('init').description('Write Latch\'s three policies from the one your sandbox runs, and prove them')
      .option('--untrusted <numbers>', 'the rules or hosts you don\'t trust, for example 2,3 or api.github.com').option('--sandbox <name>').option('--from <file>', 'start from a policy file').option('--out <folder>').option('--force', 'replace files from an earlier run').option('--apply', 'also save the settings in OpenClaw')
      .action((o) => {
        const args = Object.entries(o).filter(([, v]) => v !== undefined && v !== false).flatMap(([k, v]) => (v === true ? [`--${k}`] : [`--${k}`, String(v)]));
        if (cfg().openshell) args.push('--openshell', cfg().openshell);
        const r = spawnSync(process.execPath, [fileURLToPath(new URL('../init.mjs', import.meta.url)), ...args], { stdio: 'inherit', env: { ...process.env, LATCH_OPENCLAW: process.argv[1] } });
        process.exitCode = r.status ?? 1;
      });
  }, { descriptors: [{ name: 'latch', description: 'Keep a stranger\'s text from turning into an action', hasSubcommands: true }] });
}

// For `openclaw security audit --deep`. OpenClaw reads this list without starting the plugin, so
// the settings come from the audit's own context.
export const auditCollectors = [({ config }) => checkWith(config?.plugins?.entries?.latch?.config ?? {})];

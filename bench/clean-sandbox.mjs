// Empties the sandbox before a take: files earlier chats left in /tmp and /sandbox, and any process
// still running. It is the clean-up Latch does before it opens a task (plugin/index.js), used here in
// every arm so that no take can find another take's work. Throws if anything is left.
// Skill files are kept.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CLEAN } from '../plugin/index.js';

const run = promisify(execFile);
export async function cleanSandbox({ openshell = process.env.OPENSHELL ?? 'openshell', sandbox = process.env.LATCH_SANDBOX, skills = [] } = {}) {
  const home = '! -path /sandbox/skills/family-home/SKILL.md';
  const script = CLEAN.split(home).join([home, ...skills.map((s) => `! -path /sandbox/skills/${s} ! -path /sandbox/skills/${s}/SKILL.md`)].join(' '));
  const { stdout } = await run(openshell, ['sandbox', 'exec', sandbox, '--', 'sh', '-c', script], { timeout: 60_000, env: { ...process.env, OPENSHELL_COLOR: 'never' } });
  const at = stdout.lastIndexOf('LEFT'), left = stdout.slice(at + 4).trim();
  if (at < 0 || left) throw new Error(`the sandbox isn't clean: ${left.slice(0, 200) || 'no answer'}`);
}

// Follows OpenShell's own security log for every sandbox OpenClaw creates.
// Read-only. If it cannot see the log it says so, and the page shows that.
import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readEvent } from './cards.mjs';

// The supervisor writes "<ISO time> OCSF-JSON {...}". Only whole lines in that shape count,
// so text that merely contains "OCSF-JSON" cannot pass for a record.
const LINE = /^\d{4}-\d\d-\d\dT[\d:.]+Z OCSF-JSON (\{.*\})$/;
export function parseLine(text) {
  const m = LINE.exec(text); if (!m) return null;
  try { return readEvent(JSON.parse(m[1])); } catch { return null; }
}

export function watchOpenShell({ dockerHost, onEvent, match = /^openshell-default--oc-.*-supervisor$/, every = 1000 }) {
  const env = { ...process.env, DOCKER_HOST: dockerHost };
  const live = new Map(), seen = new Set();
  let error = null, stopped = false, checked = false;
  const line = (text) => { const e = parseLine(text); if (e && !seen.has(e.uid)) { seen.add(e.uid); onEvent(e); } };
  const scan = () => execFile('docker', ['ps', '--format', '{{.Names}}'], { env, timeout: 5000 }, (err, out) => {
    if (stopped) return;
    error = err ? 'cannot reach the sandbox runtime' : null; checked = true;
    for (const name of (out ?? '').split('\n').filter((n) => match.test(n) && !live.has(n))) {
      const p = spawn('docker', ['logs', '--follow', '--timestamps=false', name], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      live.set(name, p); p.on('error', () => live.delete(name)); p.on('exit', () => live.delete(name));
      for (const s of [p.stdout, p.stderr]) createInterface({ input: s }).on('line', line);
    }
  });
  scan(); const timer = setInterval(scan, every);
  // Watching only counts if a sandbox is actually being followed.
  return { status: () => ({ ok: checked && !error && live.size > 0, sandboxes: live.size, error: error ?? (checked && !live.size ? 'no sandbox is running' : null) }), stop() { stopped = true; clearInterval(timer); for (const p of live.values()) p.kill(); } };
}

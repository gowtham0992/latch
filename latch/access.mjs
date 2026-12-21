// What each OpenShell policy lets the assistant do, in words a parent can read,
// and the calls that switch the live sandbox between them.
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

export const POLICIES = { read: 'policy/read-only.yaml', routine: process.env.LATCH_ROUTINE_POLICY ?? 'policy/family.yaml' };
const WORDS = {
  'GET /inbox': 'Read your email', 'GET /calendar': 'Read your calendar', 'PATCH /calendar/events/*': 'Move an appointment',
  'POST /messages/robin': 'Message Robin', 'POST /messages/sam': 'Message Sam',
};
// Never allowed in any mode. Listed so the parent can see the edges, not just the middle.
export const NEVER = ['Delete an appointment', 'Open your private papers', 'Message anyone else', 'Send anything to any other address', 'Use your calendar password anywhere but your calendar'];

export function describe(file) {
  let host = null; const out = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const h = line.match(/^\s*-\s*host:\s*(\S+)/); if (h) host = h[1];
    const r = line.match(/allow:\s*\{\s*method:\s*(\w+),\s*path:\s*"?([^"}\s]+)"?\s*\}/);
    if (r) out.push({ host, method: r[1], path: r[2], words: host === 'host.openshell.internal' ? WORDS[`${r[1]} ${r[2]}`] ?? `${r[1]} ${r[2]}` : `Send to ${host}` });
  }
  return out;
}

export function openshell(root) {
  const cli = (args) => run(`${root}bin/openshell`, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: 90_000 }).then((r) => `${r.stdout}\n${r.stderr}`);
  const boxes = async () => (await cli(['sandbox', 'list'])).match(/^oc-\S+/gm) ?? [];
  return {
    boxes,
    // Loads a policy on every assistant sandbox and waits until OpenShell confirms it is in force.
    async set(mode) {
      const list = await boxes(); if (!list.length) throw new Error('no assistant sandbox yet');
      const out = [];
      for (const box of list) {
        const said = await cli(['policy', 'set', box, '--policy', `${root}${POLICIES[mode]}`, '--wait']);
        const version = Number(said.match(/active version: (\d+)/)?.[1] ?? said.match(/version (\d+)/)?.[1]);
        // Setting the policy already in force is fine; anything else must be confirmed as loaded.
        if (!/loaded|unchanged|already/i.test(said)) throw new Error(`OpenShell did not confirm the ${mode} policy: ${said.trim().slice(0, 200)}`);
        out.push({ box, version });
      }
      return out;
    },
    async history() {
      const [box] = await boxes(); if (!box) return [];
      return (await cli(['policy', 'list', box])).split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => /^\d+$/.test(p[0]))
        .map(([version, hash, status, created]) => ({ version: Number(version), hash, status, at: Number(created) }));
    },
    // OpenShell's own "allow this?" proposals for blocked addresses.
    async pending() {
      const out = [];
      for (const box of await boxes()) {
        const text = await cli(['rule', 'get', box, '--status', 'pending']);
        for (const part of text.split(/\n(?=\s*Chunk: )/)) {
          const id = part.match(/Chunk: ([\w-]+)/)?.[1]; if (!id) continue;
          const line = part.match(/Endpoints: (.*)/)?.[1] ?? '';
          out.push({ box, id, rule: part.match(/Rule: (\S+)/)?.[1] ?? null, endpoints: line.match(/[a-z0-9.-]+:\d+/gi) ?? [], scope: line.match(/\[(.*)\]/)?.[1] ?? null,
            hits: Number(part.match(/Hits: (\d+)/)?.[1] ?? 0), text: part.trim().slice(0, 1500) });
        }
      }
      return out;
    },
    reject: (box, id) => cli(['rule', 'reject', box, '--chunk-id', id, '--reason', 'Kept blocked in Latch']),
  };
}

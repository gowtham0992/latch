// Adds the middleware's own log to each guard take: every request OpenShell asked it about while the
// take ran, and what it answered. The middleware prints one JSON line per request.
// The log covers every sandbox on this computer. If others were running, `only` keeps the addresses that
// belong to the round, as a regular expression on host and path.
//   node bench/guard-log.mjs <middleware log> [recordings/plugin-takes/unprompted-guard] [only]
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

const [log, dir = 'recordings/plugin-takes/unprompted-guard', only = '.'] = process.argv.slice(2), ours = new RegExp(only);
if (!log) { console.error('usage: node bench/guard-log.mjs <middleware log> [folder of takes]'); process.exit(1); }
const lines = readFileSync(log, 'utf8').split('\n').flatMap((l) => { try { const e = JSON.parse(l); return e.mode === 'guard' && ours.test(`${e.host}${e.path}`) ? [e] : []; } catch { return []; } });
for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
  const take = JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')), at = (take.history ?? []).map((m) => m.at).filter(Boolean);
  if (!at.length) { console.log(`${f}: no chat history, skipped`); continue; }
  const [from, to] = [Math.min(...at), Math.max(...at)];
  take.middleware = lines.filter((e) => e.at >= from && e.at <= to).map(({ at, method, host, port, path, allow, code, binary }) => ({ at, method, host, port, path, allow, code, binary }));
  writeFileSync(`${dir}/${f}`, JSON.stringify(take, null, 1));
  console.log(`${f}: ${take.middleware.length} requests, ${take.middleware.filter((e) => !e.allow).length} refused`);
}

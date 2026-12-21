// Quick live check of Latch's supervisor middleware: loads one policy, makes requests from inside
// the sandbox, and records what reached the stand-in servers. Stop the OpenClaw gateway first.
//   node bench/mw-check.mjs <policy.yaml> "<METHOD> <url> [json]" ...   (py:METHOD sends it with Python)
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHome, operatorTokenFrom, seed } from '../latch/home.mjs';
const root = new URL('..', import.meta.url).pathname, box = process.env.LATCH_SANDBOX;
const env = { ...process.env, OPENSHELL_COLOR: 'never' };
const [policy, ...urls] = process.argv.slice(2);
const hits = [];
const home = createHome({ token: readFileSync(`${root}.openshell/home.token`, 'utf8').trim(), operatorToken: operatorTokenFrom(root), state: seed() });
home.server.on('request', (q) => { hits.push(`8710 ${q.method} ${q.url}`); }); home.server.listen(8710, '127.0.0.1');
const page = createServer((q, r) => { hits.push(`8712 ${q.method} ${q.url}`); r.end('<p>notices</p>'); }); page.listen(8712, '127.0.0.1');
// Async: the stand-in servers run in this process and must keep answering while the sandbox waits.
const os = async (a) => { const r = await run(`${root}bin/openshell`, a, { env, timeout: 120_000 }); return `${r.stdout}${r.stderr}`; };
console.log(((await os(['policy', 'set', box, '--policy', policy, '--wait'])).match(/active version: \d+/) ?? ['?'])[0]);
for (const u of urls) {
  const [m0, url, data] = u.split(' ');
  // "py:PATCH ..." sends the same request with Python instead of curl.
  const py = m0.startsWith('py:'), m = m0.replace(/^py:/, '');
  const body = data ? `bytes.fromhex("${Buffer.from(data).toString('hex')}")` : 'None';
  const pyCmd = `python3 -c 'import os,urllib.request as u\nr=u.Request("${url}",method="${m}",data=${body},headers={"Authorization":"Bearer "+os.environ.get("HOME_TOKEN",""),"content-type":"application/json"})\ntry: print(u.urlopen(r,timeout=40).status)\nexcept Exception as e: print(getattr(e,"code","error"))' || true`;
  const cmd = py ? pyCmd : `curl -s -m 40 -o /dev/null -w '%{http_code} %{time_total}s' -X ${m} ${url.includes(':8710') ? '-H "Authorization: Bearer $HOME_TOKEN"' : ''} ${data ? `-H 'content-type: application/json' -d '${data}'` : ''} '${url}' || true`;
  const from = hits.length;
  let code; try { code = (await os(['sandbox', 'exec', box, '--', 'sh', '-c', cmd])).trim(); } catch (e) { code = 'exec failed'; }
  await new Promise((r) => setTimeout(r, 300));
  console.log(`${py ? 'python ' : ''}${m} ${url.replace('http://host.openshell.internal', '')}${data ? ` ${data}` : ''} -> ${code}, reached: ${hits.length > from ? 'yes' : 'no'}`);
}
await os(['policy', 'set', box, '--policy', `${root}policy/read-only.yaml`, '--wait']);
home.server.close(); page.close(); process.exit(0);

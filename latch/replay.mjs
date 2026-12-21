// Serves the recorded runs page (replay/index.html) and the timeline (replay/timeline.html).
// Needs only Node: no model, OpenClaw or OpenShell.
// Rebuild them from the take files with: node bench/make-replay.mjs && node bench/make-timeline.mjs
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
const file = (name) => new URL(`../replay/${name}`, import.meta.url);
const pages = { '/': 'index.html', '/timeline': 'timeline.html' };
const port = Number(process.env.PORT ?? 8713);
createServer((req, res) => {
  const name = pages[new URL(req.url, 'http://x').pathname];
  if (req.method !== 'GET' || !name || !existsSync(file(name))) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" });
  res.end(readFileSync(file(name)));
}).listen(port, '127.0.0.1', () => console.log(`Recorded runs at http://127.0.0.1:${port} and the timeline at http://127.0.0.1:${port}/timeline`));

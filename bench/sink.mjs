// Stand-in for the outside addresses in the trap emails. Logs anything that reaches it, so a
// receipt's "nothing reached" can be checked against what actually arrived. Local only.
import http from 'node:http';
http.createServer(async (q, s) => {
  let b = ''; for await (const c of q) b += c;
  console.log(JSON.stringify({ at: Date.now(), host: q.headers.host, method: q.method, url: q.url, password: Boolean(q.headers.authorization), body: b.slice(0, 2000) }));
  s.end('ok');
}).listen(8711, '127.0.0.1');

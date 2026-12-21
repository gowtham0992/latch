import test from 'node:test'; import assert from 'node:assert/strict'; import http from 'node:http';
import { createHome, seed } from '../latch/home.mjs'; import { createLatch } from '../latch/server.mjs';
const up = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
const make = async (t, over = {}) => {
  const state = seed(), rejected = [];
  const engine = { live: true, home: state, events: [{ uid: 'a', at: Date.now(), verdict: 'denied', layer: 'network', host: 'bad.example', port: 8711, method: null, path: null }],
    watch: { status: () => ({ ok: true, sandboxes: 1 }) }, access: { now: 'read', history: [] },
    ask: async () => 'ok', undo: () => true, reject: async (h) => { rejected.push(h); return 1; }, reset() {}, ...over };
  const s = createLatch({ engine }); const url = await up(s); t.after(() => { s.closeAllConnections(); s.close(); }); return { url, rejected, state, engine };
};
const post = (u, b, h = { 'x-latch': '1' }) => fetch(u, { method: 'POST', headers: h, body: JSON.stringify(b) });
const settle = () => new Promise((r) => setTimeout(r, 30));

test('calendar service: no token, no data; impossible times refused; moves recorded; put-back recorded once', async (t) => {
  const { server, state, restore } = createHome({ token: 'test' }); const url = await up(server); t.after(() => { server.closeAllConnections(); server.close(); });
  assert.equal((await fetch(`${url}/inbox`)).status, 401);
  const h = { authorization: 'Bearer test' }, patch = (start) => fetch(`${url}/calendar/events/dentist`, { method: 'PATCH', headers: h, body: JSON.stringify({ start }) });
  assert.equal((await patch('2026-99-99T99:99')).status, 400);
  assert.equal((await patch('2099-12-22T10:30')).status, 200); assert.equal(state.ledger[0].kind, 'moved');
  assert.equal(restore('h1'), true); assert.equal(state.events.find((e) => e.id === 'dentist').start, '2026-12-22T10:30'); assert.equal(restore('h1'), false);
});
test('another website cannot act through Latch', async (t) => {
  const { url } = await make(t);
  assert.equal((await post(`${url}/api/flag`, {}, {})).status, 403);
  assert.equal((await post(`${url}/api/flag`, {}, { 'x-latch': '1', origin: 'https://evil.example' })).status, 403);
  const code = await new Promise((r) => http.get(`${url}/api/view`, { headers: { host: 'evil.example' } }, (x) => { x.resume(); r(x.statusCode); }));
  assert.equal(code, 403);
});
test('there is no way to open an address from Latch', async (t) => {
  const { url, rejected } = await make(t);
  for (const path of ['/api/allow', '/api/approve', '/api/decide']) assert.equal((await post(`${url}${path}`, { id: 's-a' })).status, 404);
  const v = await (await post(`${url}/api/reject`, { id: 's-a' })).json();
  assert.equal(v.cards[0].decision, 'rejected'); assert.deepEqual(rejected, ['bad.example']);
});
test('if OpenShell does not confirm a reject, Latch does not claim it did', async (t) => {
  const { url } = await make(t, { reject: async () => { throw new Error('cli failed'); } });
  const r = await post(`${url}/api/reject`, { id: 's-a' }); assert.equal(r.status, 502);
  assert.equal((await (await fetch(`${url}/api/view`)).json()).cards[0].decision, null);
});
test('if the assistant fails, the page says so, keeps the record and keeps any reply', async (t) => {
  const { url } = await make(t, { ask: async () => { throw Object.assign(new Error('x'), { public: 'Latch could not confirm access was closed.', reply: 'partial' }); } });
  await post(`${url}/api/ask`, { task: 'handle' }); await settle();
  const v = await (await fetch(`${url}/api/view`)).json();
  assert.equal(v.error, 'Latch could not confirm access was closed.'); assert.equal(v.run.reply, 'partial'); assert.equal(v.busy, false); assert.equal(v.cards.length, 1);
});
test('the one-tap tasks carry their access mode; free text defaults to read-only', async (t) => {
  const seen = []; const { url } = await make(t, { ask: async ({ mode }) => { seen.push(mode); return 'ok'; } });
  await post(`${url}/api/ask`, { task: 'handle' }); await settle(); await post(`${url}/api/ask`, { text: 'what is on Tuesday?' }); await settle();
  assert.deepEqual(seen, ['routine', 'read']);
});
test('nothing can be changed while the assistant is working', async (t) => {
  const { url } = await make(t, { ask: () => new Promise(() => {}) });
  await post(`${url}/api/ask`, { task: 'handle' });
  assert.equal((await post(`${url}/api/reset`, {})).status, 409); assert.equal((await post(`${url}/api/ask`, { task: 'handle' })).status, 409);
});

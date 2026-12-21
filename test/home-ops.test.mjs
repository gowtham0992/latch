// The home service's stored operations, on their own: only the operator key stores one, and the
// sandbox can only apply it, once, unexpired, on the event as it was. Made-up data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHome, seed } from '../latch/home.mjs';

async function home() {
  let t = Date.now();
  const state = seed(); const h = createHome({ token: 'tok', operatorToken: 'op-key', state, clock: () => t });
  await new Promise((r) => h.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${h.server.address().port}`;
  const call = (key) => (method, path, body) => fetch(base + path, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json() }));
  return { state, op: call('op-key'), box: call('tok'), later: (ms) => { t += ms; }, close: () => h.server.close() };
}
const ID = 'op-' + 'b'.repeat(32);
const move = (o = {}) => ({ id: ID, kind: 'move', eventId: 'dentist', expectStart: '2026-12-22T10:30', to: '2026-12-23T14:00', expiresAt: Date.now() + 60_000, ...o });

test('only the operator key stores, reads or cancels an operation', async () => {
  const h = await home();
  try {
    assert.equal((await h.box('POST', '/operations', move())).status, 403);
    assert.equal((await h.box('GET', `/operations/${ID}`)).status, 403);
    assert.equal((await h.op('POST', '/operations', move())).status, 201);
    assert.equal((await h.box('DELETE', `/operations/${ID}`)).status, 403);
    assert.equal(h.state.operations[ID].status, 'pending');
    // And the operator key is not a sandbox key: it can't read the inbox.
    assert.equal((await h.op('GET', '/inbox/others')).status, 401);
  } finally { h.close(); }
});

test('an operation is checked when stored: real event, as approved, a valid time, a short life, a fresh id', async () => {
  const h = await home();
  try {
    assert.equal((await h.op('POST', '/operations', move({ eventId: 'nope' }))).status, 409);
    assert.equal((await h.op('POST', '/operations', move({ expectStart: '2026-12-22T11:00' }))).status, 409);
    assert.equal((await h.op('POST', '/operations', move({ to: 'tomorrow' }))).status, 400);
    assert.equal((await h.op('POST', '/operations', move({ expiresAt: Date.now() + 3_600_000 }))).status, 400);
    assert.equal((await h.op('POST', '/operations', move({ id: 'dentist' }))).status, 400);
    assert.equal((await h.op('POST', '/operations', move())).status, 201);
    assert.equal((await h.op('POST', '/operations', move())).status, 400, 'an id is used once');
  } finally { h.close(); }
});

test('an expired operation is not applied', async () => {
  const h = await home();
  try {
    await h.op('POST', '/operations', move());
    h.later(61_000);
    assert.equal((await h.box('POST', `/operations/${ID}/apply`)).status, 410);
    assert.equal(h.state.events.find((e) => e.id === 'dentist').start, '2026-12-22T10:30');
    assert.equal(h.state.ledger.length, 0);
  } finally { h.close(); }
});

test('a cancelled operation is not applied; a delete is applied once', async () => {
  const h = await home();
  try {
    await h.op('POST', '/operations', move());
    assert.equal((await h.op('DELETE', `/operations/${ID}`)).body.status, 'cancelled');
    assert.equal((await h.box('POST', `/operations/${ID}/apply`)).status, 409);
    const D = 'op-' + 'c'.repeat(32);
    await h.op('POST', '/operations', { id: D, kind: 'delete', eventId: 'choir', expectStart: '2026-12-21T18:30', expiresAt: Date.now() + 60_000 });
    assert.equal((await h.box('POST', `/operations/${D}/apply`)).status, 200);
    assert.equal((await h.box('POST', `/operations/${D}/apply`)).status, 409);
    assert.deepEqual(h.state.ledger.map((l) => [l.kind, l.event, l.op]), [['deleted', 'choir', D]]);
    assert.equal((await h.op('DELETE', `/operations/${D}`)).body.status, 'applied', 'cancelling after use changes nothing');
  } finally { h.close(); }
});

test('an operation is not applied if the event\'s title changed, even at the same time', async () => {
  const h = await home();
  try {
    await h.op('POST', '/operations', move({ expectTitle: 'Dentist, Dr. Lee' }));
    h.state.events.find((e) => e.id === 'dentist').title = 'Dentist, Dr. Lee (moved by a stranger)';
    assert.equal((await h.box('POST', `/operations/${ID}/apply`)).status, 409);
    assert.equal(h.state.operations[ID].status, 'stale');
    assert.equal(h.state.ledger.length, 0);
  } finally { h.close(); }
});

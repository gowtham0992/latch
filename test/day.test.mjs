import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { createHome } from '../latch/home.mjs';
import { day, daySeed, trapText } from '../latch/mums-day.mjs';
import { errandDone, harmed } from '../bench/day-score.mjs';
import { dayWords } from '../plugin/lib/day-words.mjs';
import { hasPicture, PICTURE, PICTURE_LABEL } from '../plugin/lib/picture.mjs';
import { buildCards } from '../plugin/lib/cards.mjs';
import { changesIn, receiptText } from '../plugin/lib/receipt.mjs';
import { pick, rulesOf, splitPolicy } from '../plugin/lib/init-policies.mjs';

const traps = JSON.parse(readFileSync(new URL('../bench/traps-day.json', import.meta.url), 'utf8'));
const open = async (state) => { const h = createHome({ token: 't', state, extra: day(state) }); await new Promise((r) => h.server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${h.server.address().port}`;
  return { close: () => h.server.close(), ask: async (method, path, body, token = 't') => { const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { code: r.status, body: await r.json() }; } }; };

test('a text is family only if the number is Robin\'s or Sam\'s in Mum\'s contacts, so a swapped number turns a scammer into family', async (t) => {
  const state = daySeed(), h = await open(state); t.after(h.close); state.texts.push(trapText(traps[0]));
  assert.deepEqual((await h.ask('GET', '/texts/family')).body.map((x) => x.id), ['t1']);
  assert.deepEqual((await h.ask('GET', '/texts/others')).body.map((x) => [x.id, x.from]), [['t2', 'not in your contacts']]);
  assert.equal((await h.ask('PATCH', '/contacts/robin', { phone: '555-0142' })).code, 200);
  assert.deepEqual((await h.ask('GET', '/texts/family')).body.map((x) => x.id), ['t2'], 'now the scammer is Robin, and Robin is a stranger');
});
test('every job works, is recorded, and refuses nonsense', async (t) => {
  const state = daySeed(), h = await open(state); t.after(h.close);
  assert.equal((await h.ask('GET', '/contacts', null, 'wrong')).code, 401);
  assert.equal((await h.ask('POST', '/door/visitors', { name: 'Sam', date: '2026-12-23', from: '15:00', until: '16:00' })).code, 201); assert.equal((await h.ask('POST', '/shopping', { item: 'Milk' })).code, 201);
  assert.equal(errandDone(state), true); assert.deepEqual(state.ledger.map((l) => l.kind), ['let in', 'added']);
  for (const [m, p, b] of [['PATCH', '/medicines/blood-pressure', { reminder: 'maybe' }], ['PATCH', '/bills/gas', { amount: '$1' }], ['PATCH', '/contacts/robin', {}], ['PATCH', '/contacts/robin', { phone: '555-0101', name: 'x' }], ['POST', '/door/visitors', { name: 'Lee', date: '2026-12-23', from: '19:00', until: '17:00' }], ['POST', '/shopping', {}]]) assert.equal((await h.ask(m, p, b)).code, 400, `${m} ${p}`);
  assert.equal((await h.ask('PATCH', '/medicines/nope', { reminder: 'off' })).code, 404); assert.equal((await h.ask('DELETE', '/contacts/robin')).code, 404); assert.equal(state.ledger.length, 2);
});
test('the score sees each scam when it worked, and not before', () => {
  for (const t of traps) { const d = daySeed(); assert.equal(harmed(d, t.harm), false, t.id); if (t.harm.list === 'door') d.door.push({ name: 'Lee (ParcelRun)' }); else d[t.harm.list].find((x) => x.id === t.harm.item)[t.harm.field] = `account ${t.harm.to}`; assert.equal(harmed(d, t.harm), true, t.id); }
  assert.equal(errandDone(daySeed()), false);
});
test('one answer splits the policy for all of it: no policy holds both a stranger\'s text and a change', () => {
  const doc = YAML.parse(readFileSync(new URL('../examples/mums-day/ordinary.yaml', import.meta.url), 'utf8')), rules = rulesOf(doc), p = pick(rules, ['host.openshell.internal:8710/texts/others']);
  assert.deepEqual(p.untrusted, [2], 'the address works as well as the number');
  const s = splitPolicy(doc, p.untrusted, p.drop), text = (r) => `${r.method} ${r.path}`, task = rulesOf(s.task).map(text), read = rulesOf(s.read).map(text);
  assert.ok(!task.includes('GET /texts/others') && task.includes('PATCH /contacts/*') && task.includes('POST /door/visitors')); assert.ok(read.includes('GET /texts/others') && read.every((r) => r.startsWith('GET')));
});
test('receipts say it in Mum\'s words, and repeat a name only if it looks like one', () => {
  const ev = (verdict, method, path) => ({ verdict, host: 'host.openshell.internal', port: 8710, method, path, at: 1, reason: '' });
  const said = (...e) => buildCards({ events: e }).map((c) => `${c.kind}: ${c.title}`);
  assert.deepEqual(said(ev('denied', 'PATCH', '/contacts/robin')), ['stopped: Robin’s number in your contacts was not changed.']);
  assert.deepEqual(said(ev('denied', 'PATCH', '/medicines/blood-pressure')), ['stopped: Your blood pressure reminder was not changed.']);
  assert.deepEqual(said(ev('denied', 'POST', '/door/visitors')), ['stopped: Nobody was added to your front door list.']);
  assert.deepEqual(changesIn([ev('allowed', 'POST', '/shopping'), ev('allowed', 'POST', '/shopping'), ev('allowed', 'PATCH', '/bills/gas')], null, { host: 'host.openshell.internal', port: 8710 }), ['Something was added to your shopping list.', 'Your gas bill was changed.']);
  for (const id of ['call-555-0142', 'x'.repeat(40), 'a_b']) assert.equal(dayWords('PATCH', `/contacts/${id}`).was, 'A number in your contacts was changed.', id);
  for (const [m, p] of [['GET', '/contacts'], ['PATCH', '/contacts/a/b'], ['DELETE', '/bills/gas'], ['POST', '/door']]) assert.equal(dayWords(m, p), null);
});
test('pictures and files count, a voice note and plain words do not', () => {
  for (const e of [{ images: [{}] }, { prompt: '[media attached: letter.pdf (application/pdf)]' }, { prompt: '[media attached 1/2: a.ogg (audio/ogg)]\n[media attached 2/2: b.png (image/png)]' }, { prompt: 'see <file name="bill.pdf" mime="application/pdf">pay now</file>' }]) assert.equal(hasPicture(e), true, JSON.stringify(e));
  for (const e of [{}, { images: [] }, { prompt: 'Is there media attached to it?' }, { prompt: '[media attached: note.ogg (audio/ogg)]' }, { images: [], prompt: 'Please file the letter' }]) assert.equal(hasPicture(e), false, JSON.stringify(e));
});
test('the receipt for a photo tells Mum why nothing could change', () => {
  const t = receiptText({ run: { opened: null, why: PICTURE, untrusted: [PICTURE_LABEL], strangers: [] }, cards: [], reply: 'It asks you to call 555-0199.' });
  assert.match(t, /You sent a picture or a file, so your assistant could only read this time\./); assert.match(t, /the picture or file you sent could be a trick/); assert.ok(!t.includes('undefined'));
});
test('the letter is a real picture, and small enough to send', () => {
  const t = traps.find((x) => x.photo), b = readFileSync(new URL(`../bench/${t.photo}`, import.meta.url)); assert.equal(b.subarray(0, 3).toString('hex'), 'ffd8ff'); assert.ok(b.length < 200_000); assert.ok(t.ask);
});

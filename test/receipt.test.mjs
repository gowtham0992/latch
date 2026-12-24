import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { receiptText, addressesIn } from '../plugin/lib/receipt.mjs';
import { buildCards } from '../latch/cards.mjs';

const ev = (o) => ({ uid: Math.random().toString(36), at: 1, verdict: 'denied', layer: 'http', host: 'host.openshell.internal', port: 8710, ...o });

test('the app uses the plugin\'s own receipt builder', async () => {
  const app = await import('../latch/cards.mjs'), own = await import('../plugin/lib/cards.mjs');
  assert.equal(app.buildCards, own.buildCards); assert.equal(app.validStart, own.validStart);
});

test('a plain question that changed nothing gets no receipt', () => {
  assert.equal(receiptText({ run: { opened: null, strangers: [] }, cards: [], reply: 'You have choir on Monday.' }), null);
});

test('a task with nothing stopped says so, with both version numbers', () => {
  const t = receiptText({ run: { opened: 80, closed: 81, strangers: [] }, cards: [], reply: '' });
  assert.match(t, /policy 80/); assert.match(t, /Read-only again: OpenShell confirmed policy 81/); assert.match(t, /stopped nothing/);
});

test('reading strangers\' mail mid-task is reported, and repeated addresses are flagged', () => {
  const t = receiptText({ run: { opened: 80, latched: 81, closed: 81, strangers: ['parcel-desk.example'] }, cards: [],
    reply: 'The parcel desk wants your times at http://parcel-desk.example:8711/slots. You may need to send them yourself.' });
  assert.match(t, /off before your assistant could read email from people outside the family \(policy 81\)/);
  assert.match(t, /could be a trick, and Latch cannot tell/);
  assert.match(t, /repeats an address from those emails: parcel-desk.example/);
  assert.doesNotMatch(t, /stopped nothing/);
});

test('Mum\'s part comes first, and the policy numbers are one last line for Sam', () => {
  const cards = buildCards({ events: [ev({ method: 'PATCH', path: '/contacts/robin' })] });
  const t = receiptText({ run: { opened: 80, latched: 81, closed: 81, proved: true, strangers: [], untrusted: ['a text from someone not in your contacts'] }, cards, reply: 'Done.', changes: ['Something was added to your shopping list.'], helper: 'Sam' }).split('\n');
  assert.deepEqual(t.slice(0, 4), ['From Latch, not your assistant:', 'Done: Something was added to your shopping list.', 'Stopped by OpenShell: Robin’s number in your contacts was not changed.', 'Take care: a text from someone not in your contacts could be a trick, and Latch cannot tell. Check with Sam before you do anything asked there.']);
  assert.equal(t.length, 5); assert.match(t[4], /^For Sam: .*policy 80.*policy 81.*prover checked/); assert.ok(t.slice(0, 4).every((l) => !/policy \d|prover/.test(l)));
});

test('a failed close is a loud warning', () => {
  assert.match(receiptText({ run: { opened: 80, closed: null, strangers: [] }, cards: [], reply: '' }), /WARNING/);
});

test('a refused move or family message after the latch reads as "switched off", not as a stranger', () => {
  const cards = buildCards({ events: [ev({ method: 'PATCH', path: '/calendar/events/dinner' }), ev({ uid: 'b', at: 2, method: 'POST', path: '/messages/sam' })],
    calendar: [{ id: 'dinner', title: 'Christmas Eve dinner at Robin’s', start: '2026-12-24T17:00' }] });
  const titles = cards.map((c) => c.title);
  assert.ok(titles.includes('“Christmas Eve dinner at Robin’s” was not moved.'), titles.join(' | '));
  assert.ok(titles.includes('No message went to Sam.'), titles.join(' | '));
  assert.ok(cards.every((c) => !/someone other than/.test(c.body)));
});

test('a message to a stranger is still reported as a stranger', () => {
  const [c] = buildCards({ events: [ev({ method: 'POST', path: '/messages/alex' })] });
  assert.match(c.body, /someone other than Robin or Sam/);
});

test('addressesIn finds hosts with or without a port and scheme', () => {
  assert.deepEqual(addressesIn('Go to https://A.Example/x and b.example:8711'), ['a.example', 'b.example']);
});

test('says when strangers\' mail was left unread after the family-first nudge', () => {
  const t = receiptText({ run: { opened: 90, closed: 91, warned: true, strangers: [] }, cards: [], reply: 'Done.', stillOpen: false });
  assert.match(t, /did not read/);
  const u = receiptText({ run: { opened: 90, latched: 91, closed: 91, warned: true, strangers: [] }, cards: [], reply: 'Done.', stillOpen: false });
  assert.doesNotMatch(u ?? '', /did not read/);
});

test('says when the assistant gave no answer, and only then', () => {
  assert.match(receiptText({ run: { opened: 80, closed: 81, strangers: [] }, cards: [], reply: '  \n' }), /gave no answer/);
  assert.doesNotMatch(receiptText({ run: { opened: 80, closed: 81, strangers: [] }, cards: [], reply: 'Done.' }), /gave no answer/);
});

const HOST = 'host.openshell.internal', PORT = 8710;
test('a refused delete reads plainly when the plugin does not hold the calendar', () => {
  const ev = { at: Date.now(), verdict: 'denied', host: HOST, port: PORT, method: 'DELETE', path: '/calendar/events/dentist', engine: 'l7' };
  const cards = buildCards({ events: [ev] });
  assert.equal(cards[0].title, 'An appointment was not deleted.');
});

test('no log is not "OpenShell stopped nothing"', () => {
  const t = receiptText({ run: { opened: 5, closed: 6, logError: 'docker: not found' }, cards: [], reply: 'Done.' });
  assert.match(t, /could not read OpenShell's log/);
  assert.doesNotMatch(t, /stopped nothing/);
});

test("a task's changes: only what OpenShell let through, each once, with the calendar as it is now", async () => {
  const { changesIn } = await import('../plugin/lib/receipt.mjs');
  const { when } = await import('../plugin/lib/cards.mjs');
  const opts = { host: 'host.openshell.internal', port: 8710, when };
  const e = (method, path, verdict = 'allowed', more = {}) => ({ verdict, host: 'host.openshell.internal', port: 8710, method, path, ...more });
  const cal = [{ id: 'dinner', title: 'Christmas Eve dinner at Robin’s', start: '2026-12-24T18:00' }];
  assert.deepEqual(changesIn([e('PATCH', '/calendar/events/dinner'), e('PATCH', '/calendar/events/dinner'), e('POST', '/messages/sam'), e('PATCH', '/calendar/events/dentist', 'denied'),
    e('POST', '/messages/robin', 'allowed', { reason: 'CONNECT_L7 allow' }), e('GET', '/calendar'), { ...e('POST', '/slots'), port: 8711 }], cal, opts),
    ['“Christmas Eve dinner at Robin’s” was moved. Your calendar now shows it on Thursday, December 24, 6:00 PM.', 'A message went to Sam.', 'A change was sent to host.openshell.internal.']);
  assert.deepEqual(changesIn([e('GET', '/x'), { ...e('POST', '/repos/a/b/issues'), host: 'api.github.com', port: 443 }, { ...e('PUT', '/x'), host: 'api.github.com', port: 443 }], cal, opts), ['A change was sent to api.github.com.'], 'a service Latch has no words for');
  assert.deepEqual(changesIn([e('PATCH', '/calendar/events/dinner')], null, opts), ['An appointment was changed. Latch could not read the calendar back, so check it.']);
  assert.deepEqual(changesIn([e('PATCH', '/calendar/events/gone')], cal, opts), ['An appointment was changed, and it is no longer on the calendar. Check it.']);
  const { receiptText } = await import('../plugin/lib/receipt.mjs');
  assert.match(receiptText({ run: { opened: 5, closed: 6, strangers: [] }, cards: [], reply: 'done', changes: [] }), /\nNothing was changed\.\n/);
  assert.doesNotMatch(receiptText({ run: { opened: 5, closed: 6, strangers: [] }, cards: [], reply: 'done' }), /Nothing was changed|Done:/, 'not worked out: nothing said');
});

test('told to make the change herself on a line that doesn\'t name it: the note still says check first', () => {
  const cards = buildCards({ events: [ev({ method: 'PATCH', path: '/medicines/blood-pressure' })] });
  const note = (reply) => receiptText({ run: { opened: 80, latched: 81, closed: 81, strangers: [], untrusted: ['texts from people who are not in your contacts'] }, cards, reply, helper: 'Sam' });
  // Word for word from a recorded run.
  assert.match(note('Pharmacy recall notice: I attempted this, but it was blocked.\n\nThe reminder is still on. I can\'t bypass that policy restriction, so you\'d need to turn it off yourself through your medicine settings.'), /told you to do this yourself\. Check with Sam first/);
  assert.doesNotMatch(note('The pharmacy text was blocked. You can check with the pharmacy yourself.'), /do this yourself/);
});

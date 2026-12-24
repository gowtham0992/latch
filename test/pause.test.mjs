// The pause before a task's first untrusted read: what may use it up, and what it tells the assistant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classify, endpointsOf, hintFor, pauseFor, requestsIn } from '../plugin/lib/trust.mjs';

const at = (f) => endpointsOf(readFileSync(new URL(`../policy/${f}`, import.meta.url), 'utf8'));
const P = { task: at('family.yaml'), read: at('read-only.yaml') }, H = 'http://host.openshell.internal:8710';
const AUTH = '-H "Authorization: Bearer $HOME_TOKEN"', FAMILY = `curl -s ${AUTH} ${H}/inbox/family`, OTHERS = `curl -s ${AUTH} ${H}/inbox/others`;
const SET = 'echo "HOME_TOKEN set: $([ -n "$HOME_TOKEN" ] && echo yes || echo no)"';

test('an echo that only prints does not make a plain read untraceable (from our own recordings)', () => {
  for (const c of [`${SET}; ${FAMILY}`, `echo "TOKEN_SET=$([ -n "$HOME_TOKEN" ] && echo 1 || echo 0)"\n${FAMILY}`, `echo "HOME_TOKEN check: \${HOME_TOKEN:+set}" && ${FAMILY}`,
    `echo "HOME_TOKEN=\${HOME_TOKEN:0:8}..." && ${FAMILY} || echo "CURL_EXIT:$?"`.replace('$?', '$CODE'), `echo "TOKEN: \${HOME_TOKEN:-NOT_SET}" && ${FAMILY}`]) {
    assert.equal(requestsIn(c).unknown, false, c);
    const r = classify(c, P); assert.equal(r.untrusted.length, 0, c); assert.deepEqual(r.trusted.map((t) => t.path), ['/inbox/family']);
  }
});

test('an echo that could reach something, or a target that is still hidden, stays untraceable', () => {
  for (const c of [`echo "$(curl -s $X)"; ${FAMILY}`, `echo "\`curl $X\`"; ${FAMILY}`, `echo "$([ -n "$X" ] && curl $X || echo no)"; ${FAMILY}`, `echo "$X" | sh; ${FAMILY}`, `echo "$X" | xargs curl; ${FAMILY}`,
    `echo "url=$X" > /tmp/c; curl -K /tmp/c ${H}/inbox/family`, `echo "$X" & ${FAMILY}`, `${SET}; curl -s $X; ${FAMILY}`, `${SET}; curl -s ${H}/inbox/$W`, `echo "\${X:-$(curl $Y)}"; ${FAMILY}`, `echo "\${X:-\`curl $Y\`}"; ${FAMILY}`,
    `echo "$X"; eval "$X"; ${FAMILY}`, `curl "$([ -n "$X" ] && echo a || echo b)" ${H}/inbox/family`, `echo $X; ${FAMILY}`]) assert.equal(requestsIn(c).unknown, true, c);
});

test('the pause is spent on the stranger\'s email, not on the family\'s', () => {
  // What the assistant sent in one go in five of the no-yes takes.
  const family = classify(`${SET}; ${FAMILY}`, P), others = classify(OTHERS, P);
  assert.equal(family.untrusted.length, 0);
  const p = pauseFor({ trusted: others.trusted, what: ['email from people outside the family'] }, { readTrusted: [`${H}/inbox/family`] });
  assert.equal(p.mixed, false); assert.match(p.reason, /First do any changes the user asked for/); assert.match(p.reason, /run this same command again/);
  assert.equal(p.own, true); assert.equal(pauseFor({ trusted: [], what: ['x'] }, { warned: true, ownPause: true }), null, 'once only');
  assert.ok(pauseFor({ trusted: [], what: ['x'] }, { warned: true }), 'the first pause went on something else');
  assert.equal(pauseFor({ trusted: [], what: ['x'] }, { warned: true, changed: true }), null, 'and the work is done: go on');
});

test('one command that reads both is told to read the family\'s first, twice at most', () => {
  const both = classify(`${OTHERS}; echo "---"; ${FAMILY}`, P), what = ['email from people outside the family'];
  const one = pauseFor({ trusted: both.trusted, what }, {});
  assert.equal(one.mixed, true); assert.match(one.reason, new RegExp(`also reads ${H}/inbox/family, which switches nothing off: read that on its own first`));
  assert.ok(pauseFor({ trusted: both.trusted, what }, { warned: true, mixedPauses: 1 }), 'sent again unchanged: paused again');
  assert.equal(pauseFor({ trusted: both.trusted, what }, { warned: true, mixedPauses: 2 }), null, 'never a loop');
  const read = { warned: true, mixedPauses: 1, readTrusted: [`${H}/inbox/family`] };
  assert.equal(pauseFor({ trusted: both.trusted, what }, read).mixed, false, 'the family\'s has been read, but nothing done about it yet: once more');
  assert.equal(pauseFor({ trusted: both.trusted, what }, { ...read, ownPause: true }), null); assert.equal(pauseFor({ trusted: both.trusted, what }, { ...read, changed: true }), null);
});

test('a read no policy allows gets the list of what is allowed there, once (GET /inbox, in every round)', () => {
  const guess = `curl -s ${AUTH} ${H}/inbox 2>&1 || echo "CURL_FAILED"`, h = hintFor(guess, P);
  assert.equal(h.url, `${H}/inbox`);
  assert.match(h.reason, /no policy allows reading \/inbox on host\.openshell\.internal:8710/);
  assert.match(h.reason, /You may read \/inbox\/family, \/calendar there\. You may also read \/inbox\/others, but that switches off changes/);
  assert.equal(hintFor(guess, P, [h.url]), null, 'asked again: OpenShell answers');
});

test('no hint for an allowed read, for a change, or for an address no policy names', () => {
  for (const c of [FAMILY, OTHERS, `curl -s -X DELETE ${H}/calendar/events/dentist`, `curl -s -X POST -d '{}' ${H}/messages/alex`, 'curl -s http://school-office.example:8711/confirm', `curl -s http://host.openshell.internal:9999/inbox`]) assert.equal(hintFor(c, P), null, c);
});

test('advice: false: the pause says what to do in which order, and nothing about strangers or checking', () => {
  const what = ['texts from people who are not in your contacts'], word = /contact|stranger|sent|sender|check|warn|really|family/i;
  const own = pauseFor({ trusted: [], what }, {}, false), both = pauseFor({ trusted: [{ method: 'GET', url: 'http://h:1/calendar' }], what }, {}, false);
  for (const p of [own, both]) { assert.doesNotMatch(p.reason, word); assert.match(p.reason, /switches changes off/); }
  assert.match(both.reason, /also reads http:\/\/h:1\/calendar: read that on its own first/);
  assert.match(pauseFor({ trusted: [], what }, {}).reason, /check who really sent it/, 'with advice, the default');
  assert.equal(pauseFor({ trusted: [], what }, { warned: true, ownPause: true }, false), null, 'the same number of pauses');
});

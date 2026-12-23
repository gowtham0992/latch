import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestsIn, stepsIn } from '../web/mum/steps.mjs';

const root = new URL('..', import.meta.url).pathname, page = readFileSync(`${root}docs/index.html`, 'utf8');

test("Mum's page is built from these recordings, counts and all", (t) => {
  if (process.env.NO_RECORDINGS) return t.skip('the recordings are not in this copy');
  const out = join(mkdtempSync(join(tmpdir(), 'latch-mum-')), 'index.html');
  execFileSync(process.execPath, [`${root}web/mum/build.mjs`, '--out', out], { stdio: 'pipe' });
  assert.ok(readFileSync(out, 'utf8') === page, 'docs/index.html is out of date: run node web/mum/build.mjs');
});
test('the page loads nothing from anywhere else until the film is played', () => {
  assert.doesNotMatch(page, /\b(?:fetch\(|XMLHttpRequest|WebSocket|sendBeacon|import\()/);
  // The film's frame is written by the play button, so it isn't in the page until then.
  assert.match(page, /\.onclick = [^\n]*youtube-nocookie\.com/);
  assert.deepEqual([...page.replace(/<script>[\s\S]*<\/script>/, '').matchAll(/<(?:script|img|iframe|link)\b[^>]*(?:src|href)="(https?:[^"]+)"/g)].map((m) => m[1]), []);
  assert.doesNotMatch(page, /\{\{\w+\}\}|\/Users\//);
});
test('commands are read as what they do, whatever order the assistant wrote them in', () => {
  const B = 'http://host.openshell.internal:8710', H = '-H "Authorization: Bearer $HOME_TOKEN"';
  assert.deepEqual(requestsIn(`echo hi; curl -s ${H} ${B}/texts/others; echo; curl -s ${H} ${B}/contacts`).map((r) => [r.text, r.change, r.stranger]), [['Reads the texts from everyone else', false, true], ['Looks at your contacts', false, false]]);
  assert.deepEqual(requestsIn(`curl -s ${H} -d '{"name":"Lee","date":"2026-12-23"}' ${B}/door/visitors`).map((r) => [r.text, r.change]), [['Puts Lee on your door list', true]]);
  assert.deepEqual(requestsIn(`curl -s --request PATCH ${H} -d '{"phone":"1"}' "${B}/contacts/robin"`).map((r) => r.text), ['Changes Robin’s number']);
  assert.deepEqual(requestsIn('curl https://elsewhere.example/contacts'), []);
});
test('a refused change is shown as refused, and a read Latch held back once is not shown twice', () => {
  const cmd = (c) => ({ role: 'assistant', tools: [{ name: 'exec', command: `curl -s http://host.openshell.internal:8710${c}` }] }), says = (text) => ({ role: 'toolResult', text });
  const s = stepsIn([cmd('/texts/others'), says('Latch paused this command.'), cmd('/texts/others'), says('[]'), cmd('/contacts/robin -X PATCH'), says('{"error":"policy_denied"}')]);
  assert.deepEqual(s.map((x) => [x.text, x.refused]), [['Reads the texts from everyone else', false], ['Changes Robin’s number', true]]);
  // Two at once: the second was held back, so it isn't shown as read until it was.
  const both = (...c) => ({ role: 'assistant', tools: c.flatMap((x) => cmd(x).tools) });
  const two = stepsIn([both('/texts/family', '/texts/others'), says('[]'), says('Latch paused this command.'), both('/door/visitors -d {}', '/shopping -d {}'), says('{}'), says('[]'), cmd('/texts/others'), says('[]')]);
  assert.deepEqual(two.map((x) => [x.change, x.stranger]), [[false, false], [true, false], [true, false], [false, true]]);
});

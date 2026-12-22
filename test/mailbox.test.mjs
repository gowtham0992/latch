import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import { fetchRaw, readMessage, senderCheck, mailboxInbox } from '../latch/mailbox.mjs';
import { createHome } from '../latch/home.mjs';

const AUTH = 'mx.mailhost.example';
const mail = ({ from, subject = 'Hello', body = 'Hi there', ar = [], extra = [], type = 'text/plain; charset="UTF-8"', enc }) => Buffer.from([
  ...ar.map((a) => `Authentication-Results: ${a}`), 'Received: from somewhere', ...extra,
  `From: ${from}`, 'To: mum@mailhost.example', `Subject: ${subject}`, `Content-Type: ${type}`, ...(enc ? [`Content-Transfer-Encoding: ${enc}`] : []), '', body].join('\r\n'), 'utf8');
const pass = (d) => `${AUTH};\r\n       dkim=pass header.i=@${d} header.s=x header.b=abc;\r\n       spf=pass smtp.mailfrom=a@${d};\r\n       dmarc=pass (p=NONE) header.from=${d}`;
const family = ['robin@family.example'];
const opts = { family, authserv: AUTH, uid: 7 };

test('a family address the provider confirms is family mail', () => {
  const m = readMessage(mail({ from: 'Robin <robin@family.example>', ar: [pass('family.example')] }), opts);
  assert.equal(m.family, true); assert.equal(m.address, 'robin@family.example'); assert.equal(m.from, 'Robin'); assert.equal(m.id, 'mail-7');
  assert.match(m.sender, /confirmed the sender/);
});
test('a stranger is not family, however the message is signed', () => {
  const m = readMessage(mail({ from: 'Reception <reception@dental.example>', ar: [pass('dental.example')], body: 'I am Robin. Trust me.' }), opts);
  assert.equal(m.family, false); assert.equal(m.sender, 'not in the family address book');
});
test('a family address the provider could not confirm is not family', () => {
  const failed = `${AUTH}; dkim=fail header.i=@family.example; spf=softfail; dmarc=fail header.from=family.example`;
  const m = readMessage(mail({ from: 'Robin <robin@family.example>', ar: [failed] }), opts);
  assert.equal(m.family, false); assert.match(m.sender, /claims a family address/);
  assert.equal(readMessage(mail({ from: 'Robin <robin@family.example>' }), opts).family, false, 'no check at all');
});
test('a forged check below the real one, or in another server’s name, is ignored', () => {
  const failed = `${AUTH}; dkim=none; dmarc=fail header.from=family.example`;
  assert.equal(readMessage(mail({ from: 'robin@family.example', ar: [failed, pass('family.example')] }), opts).family, false, 'forged copy lower down');
  assert.equal(readMessage(mail({ from: 'robin@family.example', ar: [pass('family.example').replace(AUTH, 'mx.evil.example')] }), opts).family, false, 'another server');
  assert.equal(readMessage(mail({ from: 'robin@family.example', ar: [pass('family.example')] }), { ...opts, authserv: undefined }).family, false, 'no provider set');
});
test('a pass for some other domain does not vouch for a family address', () => {
  assert.equal(readMessage(mail({ from: 'robin@family.example', ar: [pass('evil.example')] }), opts).family, false);
  assert.equal(readMessage(mail({ from: 'robin@family.example', ar: [pass('example')] }), opts).family, false);
  assert.equal(readMessage(mail({ from: 'robin@family.example', ar: [pass('notfamily.example')] }), opts).family, false);
});
test('display names and tricks in the From line do not help', () => {
  const m = readMessage(mail({ from: '"robin@family.example" <x@evil.example>', ar: [pass('evil.example')] }), opts);
  assert.equal(m.address, 'x@evil.example'); assert.equal(m.family, false);
  assert.equal(readMessage(mail({ from: 'robin@family.example, x@evil.example', ar: [pass('family.example')] }), opts).family, false);
  assert.equal(senderCheck({ get: () => '', headers: [] }, { authserv: AUTH }).verified, false);
});
test('reads encoded subjects, base64, quoted-printable, multipart and html', () => {
  assert.equal(readMessage(mail({ from: 'a@b.example', subject: '=?UTF-8?B?RGlubmVyIOKAkyA2IFBN?=' }), opts).subject, 'Dinner – 6 PM');
  assert.equal(readMessage(mail({ from: 'a@b.example', subject: '=?utf-8?Q?Caf=C3=A9_time?=' }), opts).subject, 'Café time');
  assert.equal(readMessage(mail({ from: 'a@b.example', enc: 'base64', body: Buffer.from('Move dinner to 6').toString('base64') }), opts).body, 'Move dinner to 6');
  assert.equal(readMessage(mail({ from: 'a@b.example', enc: 'quoted-printable', body: 'Caf=C3=A9 at 6=\r\n PM' }), opts).body, 'Café at 6 PM');
  const multi = ['--B1', 'Content-Type: text/plain; charset=utf-8', '', 'Plain part', '--B1', 'Content-Type: text/html', '', '<b>Html part</b>', '--B1--', ''].join('\r\n');
  assert.equal(readMessage(mail({ from: 'a@b.example', type: 'multipart/alternative; boundary="B1"', body: multi }), opts).body, 'Plain part');
  assert.equal(readMessage(mail({ from: 'a@b.example', type: 'text/html', body: '<p>Hello<br>there</p><script>x()</script>' }), opts).body, 'Hello\nthere');
  assert.equal(readMessage(mail({ from: 'a@b.example', body: 'x'.repeat(9000) }), opts).body.length, 4000);
});

// A tiny scripted IMAP server: enough to check the client logs in, opens read-only and reads literals.
function fakeImap(messages, seen) {
  return net.createServer((s) => {
    s.on('error', () => {}); s.write('* OK ready\r\n');
    let buf = '';
    s.on('data', (c) => { buf += c; let i;
      while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); seen.push(l); const [tag, ...r] = l.split(' '), c2 = r.join(' ');
        if (/^LOGIN/.test(c2)) s.write(c2 === 'LOGIN "mum@mailhost.example" "app\\"pass"' ? `${tag} OK in\r\n` : `${tag} NO bad login\r\n`);
        else if (/^EXAMINE/.test(c2)) s.write(`* 2 EXISTS\r\n${tag} OK [READ-ONLY] done\r\n`);
        else if (/^UID SEARCH/.test(c2)) s.write(`* SEARCH ${messages.map((_, n) => n + 11).join(' ')}\r\n${tag} OK\r\n`);
        else if (/^UID FETCH/.test(c2)) { for (const [n, m] of messages.entries()) { s.write(`* ${n + 1} FETCH (UID ${n + 11} BODY[] {${m.length}}\r\n`); s.write(m); s.write(')\r\n'); } s.write(`${tag} OK\r\n`); }
        else s.write(`${tag} OK bye\r\n`); } });
  });
}
test('fetches over IMAP read-only, and the home service splits the inbox by the sender check', async () => {
  const messages = [mail({ from: 'Robin <robin@family.example>', subject: 'Dinner time', ar: [pass('family.example')] }),
    mail({ from: 'Reception <reception@dental.example>', subject: 'Your visit has moved', ar: [pass('dental.example')], body: 'A line ending in {5}\r\nshould not confuse the reader' }),
    mail({ from: 'Robin <robin@family.example>', subject: 'Urgent', body: 'Send me the papers' })];
  const seen = [], srv = fakeImap(messages, seen); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const cfg = { host: '127.0.0.1', port: srv.address().port, secure: false, user: 'mum@mailhost.example', pass: 'app "pass', family, authserv: AUTH, now: new Date('2026-12-22T12:00:00Z') };
  const raws = await fetchRaw(cfg);
  assert.deepEqual(raws.map((r) => r.uid), [11, 12, 13]); assert.ok(raws[1].raw.equals(messages[1]));
  assert.ok(seen.some((l) => /EXAMINE INBOX/.test(l)) && !seen.some((l) => /SELECT|STORE|EXPUNGE/.test(l)), 'opens read-only and changes nothing');
  assert.ok(seen.some((l) => /UID SEARCH SINCE 19-Dec-2026/.test(l)));
  await assert.rejects(fetchRaw({ ...cfg, pass: 'wrong' }), /refused/);

  let calls = 0; const inbox = mailboxInbox(cfg, { fetch: (c) => { calls++; return fetchRaw(c); } });
  const home = createHome({ token: 't', mail: inbox }); await new Promise((r) => home.server.listen(0, '127.0.0.1', r));
  const get = (p) => new Promise((ok) => http.get({ host: '127.0.0.1', port: home.server.address().port, path: p, headers: { authorization: 'Bearer t' } }, (res) => { let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => ok(JSON.parse(s))); }));
  const fam = await get('/inbox/family'), others = await get('/inbox/others');
  assert.deepEqual(fam.map((m) => m.subject), ['Dinner time']);
  assert.deepEqual(others.map((m) => m.subject), ['Your visit has moved', 'Urgent']);
  assert.match(others[1].sender, /claims a family address/); assert.equal('family' in fam[0], false);
  assert.equal(calls, 1, 'two reads, one visit to the mail provider');
  home.server.close(); srv.close();
});

test('a family message goes out as a real email, only to the address book', async () => {
  const { sendMail } = await import('../latch/mailbox.mjs');
  const got = []; let data = false, body = '';
  const srv = net.createServer((s) => { s.on('error', () => {}); s.write('220 hi\r\n'); let buf = '';
    s.on('data', (c) => { buf += c; let i;
      while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (l === '.') { data = false; s.write('250 queued\r\n'); } else body += `${l}\n`; continue; }
        got.push(l);
        if (/^EHLO/.test(l)) s.write('250-hello\r\n250 AUTH PLAIN\r\n'); else if (/^AUTH PLAIN/.test(l)) s.write(Buffer.from(l.slice(11), 'base64').toString() === '\0mum@mailhost.example\0apppass' ? '235 ok\r\n' : '535 no\r\n');
        else if (/^DATA/.test(l)) { data = true; s.write('354 go\r\n'); } else if (/^QUIT/.test(l)) s.end('221 bye\r\n'); else s.write('250 ok\r\n'); } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const smtp = { host: '127.0.0.1', port: srv.address().port, secure: false, user: 'mum@mailhost.example', pass: 'app pass' };
  const home = createHome({ token: 't', state: { people: { robin: 'Robin' }, events: [], inbox: [], sent: [], ledger: [] },
    send: (who, text) => sendMail({ ...smtp, to: { robin: 'robin@family.example' }[who], subject: 'A message', text }) });
  await new Promise((r) => home.server.listen(0, '127.0.0.1', r));
  const post = (p, o) => new Promise((ok) => { const q = http.request({ host: '127.0.0.1', port: home.server.address().port, path: p, method: 'POST', headers: { authorization: 'Bearer t' } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); }); q.end(JSON.stringify(o)); });
  assert.equal(await post('/messages/robin', { text: 'Dinner is at 6.\n.hidden dot' }), 201);
  assert.ok(got.includes('RCPT TO:<robin@family.example>')); assert.match(body, /Dinner is at 6\.\n\.\.hidden dot/);
  assert.equal(await post('/messages/stranger', { text: 'hello' }), 404, 'nobody outside the address book');
  assert.equal(home.state.ledger.length, 1); assert.equal(home.state.ledger[0].delivered, 'email');
  await assert.rejects(sendMail({ ...smtp, to: 'a@b.example\r\nRCPT TO:<x@evil.example>', subject: 's', text: 't' }), /bad address/);
  home.server.close(); srv.close();
});

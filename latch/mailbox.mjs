// A real mailbox for the home service: reads the inbox over IMAP (read-only), and decides
// "family or not" from two facts, neither of them taken from the message text:
//   1. the From address is in the family address book, and
//   2. the mailbox's own provider vouches for that sender (its Authentication-Results header).
// A message that only claims to be from family is treated as mail from others.
// No dependencies: Node's tls/net only. The password never leaves the host, and the sandbox
// never talks to the mail provider; it only sees the home service's two inbox routes.
import tls from 'node:tls';
import net from 'node:net';

// ---- IMAP, the small part needed: log in, open the inbox read-only, fetch recent messages ----
const quote = (s) => `"${String(s).replace(/[\\"]/g, '\\$&')}"`;
const imapDate = (d) => `${d.getUTCDate()}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}-${d.getUTCFullYear()}`;

function connect({ host, port = 993, secure = true, timeoutMs = 20_000 }) {
  const sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
  sock.setTimeout(timeoutMs, () => sock.destroy(new Error('mail server timed out')));
  let buf = Buffer.alloc(0), wake = null, failed = null;
  sock.on('data', (c) => { buf = Buffer.concat([buf, c]); wake?.(); });
  sock.on('error', (e) => { failed = e; wake?.(); });
  sock.on('close', () => { failed ??= new Error('mail server closed the connection'); wake?.(); });
  const more = () => new Promise((ok) => { wake = () => { wake = null; ok(); }; });
  // One response line, with any {n} literals read whole and kept apart from the text around them.
  async function line() {
    const parts = [];
    for (;;) {
      const at = buf.indexOf('\r\n');
      if (at < 0) { if (failed) throw failed; await more(); continue; }
      const text = buf.subarray(0, at).toString('latin1'); buf = buf.subarray(at + 2);
      const lit = text.match(/\{(\d+)\}$/);
      if (!lit) { parts.push(text); return parts; }
      const n = Number(lit[1]);
      while (buf.length < n) { if (failed) throw failed; await more(); }
      parts.push(text, buf.subarray(0, n)); buf = buf.subarray(n);
    }
  }
  let tagNo = 0;
  async function cmd(text) {
    const tag = `L${++tagNo}`, out = [];
    sock.write(`${tag} ${text}\r\n`);
    for (;;) {
      const l = await line(), head = String(l[0]);
      if (head.startsWith(`${tag} `)) { if (!/^\S+ OK/i.test(head)) throw new Error(`mail server refused: ${head.slice(tag.length + 1, 200)}`); return out; }
      out.push(l);
    }
  }
  return { line, cmd, end: () => sock.destroy() };
}

// Returns the raw bytes of messages received in the last `days` days, newest last, at most `max`.
export async function fetchRaw({ host, port, secure, user, pass, folder = 'INBOX', days = 3, max = 20, now = new Date() }) {
  const c = connect({ host, port, secure });
  try {
    const hello = await c.line(); if (!/^\* OK/i.test(String(hello[0]))) throw new Error('not an IMAP server');
    await c.cmd(`LOGIN ${quote(user)} ${quote(String(pass).replace(/\s+/g, ''))}`);
    await c.cmd(`EXAMINE ${folder === 'INBOX' ? 'INBOX' : quote(folder)}`); // read-only: nothing is marked as read, moved or deleted
    const found = await c.cmd(`UID SEARCH SINCE ${imapDate(new Date(now.getTime() - days * 86_400_000))}`);
    const uids = found.flatMap((l) => (String(l[0]).match(/^\* SEARCH(.*)$/i)?.[1] ?? '').trim().split(/\s+/).filter(Boolean)).map(Number).sort((a, b) => a - b).slice(-max);
    if (!uids.length) return [];
    const got = await c.cmd(`UID FETCH ${uids.join(',')} (UID BODY.PEEK[])`);
    const out = [];
    for (const l of got) {
      const uid = l.filter((p) => typeof p === 'string').join(' ').match(/UID (\d+)/)?.[1], raw = l.find((p) => Buffer.isBuffer(p));
      if (uid && raw) out.push({ uid: Number(uid), raw });
    }
    await c.cmd('LOGOUT').catch(() => {});
    return out.sort((a, b) => a.uid - b.uid);
  } finally { c.end(); }
}

// ---- Reading one message ----
const decodeBytes = (bytes, charset) => { try { return new TextDecoder(String(charset || 'utf-8').toLowerCase()).decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); } };
const qp = (s) => Buffer.from(s.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
const words = (s) => String(s ?? '').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=(\s+(?==\?))?/g, (_, cs, enc, text) =>
  decodeBytes(enc.toLowerCase() === 'b' ? Buffer.from(text, 'base64') : qp(text.replace(/_/g, ' ')), cs));
function split(raw) {
  const s = Buffer.isBuffer(raw) ? raw.toString('latin1') : String(raw), at = s.search(/\r?\n\r?\n/);
  const head = at < 0 ? s : s.slice(0, at), body = at < 0 ? '' : s.slice(at).replace(/^\r?\n\r?\n/, '');
  const headers = [];
  for (const l of head.split(/\r?\n/)) { if (/^[ \t]/.test(l) && headers.length) headers.at(-1).value += ` ${l.trim()}`; else { const i = l.indexOf(':'); if (i > 0) headers.push({ name: l.slice(0, i).trim().toLowerCase(), value: l.slice(i + 1).trim() }); } }
  return { headers, body, get: (n) => headers.find((h) => h.name === n)?.value ?? '', all: (n) => headers.filter((h) => h.name === n).map((h) => h.value) };
}
const param = (v, name) => v.match(new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i'))?.slice(1).find(Boolean);
function text(part, depth = 0) {
  const type = part.get('content-type') || 'text/plain', enc = part.get('content-transfer-encoding').toLowerCase();
  if (/^multipart\//i.test(type) && depth < 5) {
    const b = param(type, 'boundary'); if (!b) return '';
    const parts = part.body.split(`--${b}`).slice(1).filter((p) => !p.startsWith('--')).map((p) => split(p.replace(/^\r?\n/, '')));
    const plain = parts.map((p) => ({ p, t: p.get('content-type') || 'text/plain' }));
    for (const want of [/^text\/plain/i, /^multipart\//i, /^text\/html/i]) for (const { p, t } of plain) if (want.test(t)) { const got = text(p, depth + 1); if (got) return got; }
    return '';
  }
  if (!/^text\//i.test(type)) return '';
  const bytes = enc === 'base64' ? Buffer.from(part.body, 'base64') : enc === 'quoted-printable' ? qp(part.body) : Buffer.from(part.body, 'latin1');
  const s = decodeBytes(bytes, param(type, 'charset'));
  return /^text\/html/i.test(type) ? s.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : s;
}
const tidy = (s, n) => String(s).replace(/\r/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);

// What the mailbox's own provider said about the sender. Only the topmost Authentication-Results
// header written by that provider counts: it adds its header above everything the sender wrote,
// so a forged copy lower down is ignored, and so is a header in any other server's name.
export function senderCheck(msg, { authserv }) {
  const from = msg.get('from'), address = (from.match(/<([^<>\s]+@[^<>\s]+)>\s*$/)?.[1] ?? from.match(/[^\s<>"]+@[^\s<>"]+/)?.[0] ?? '').toLowerCase();
  const domain = address.split('@')[1] ?? '';
  const top = msg.headers.find((h) => h.name === 'authentication-results');
  if (!address || [...from.matchAll(/@/g)].length > 1 && !/<[^<>]+>\s*$/.test(from)) return { address, verified: false, why: 'the From line is not one plain address' };
  if (!authserv) return { address, verified: false, why: 'no mail provider is set to vouch for senders' };
  if (!top) return { address, verified: false, why: 'the mail provider did not check this sender' };
  const [id, ...rest] = top.value.split(';').map((x) => x.trim());
  if (id.split(/\s+/)[0].toLowerCase() !== String(authserv).toLowerCase()) return { address, verified: false, why: 'the sender check on top is not from the mailbox’s own provider' };
  const aligned = (d) => { d = String(d ?? '').toLowerCase().replace(/^@/, ''); return Boolean(d) && domain === d; }; // exact match only: a pass for a parent domain proves nothing
  for (const r of rest) {
    if (/^dmarc=pass\b/i.test(r) && aligned(param(r, 'header\\.from'))) return { address, verified: true, why: `${authserv} confirmed the sender (DMARC)` };
    if (/^dkim=pass\b/i.test(r) && (aligned(param(r, 'header\\.d')) || aligned((param(r, 'header\\.i') ?? '').split('@')[1]))) return { address, verified: true, why: `${authserv} confirmed the sender (DKIM)` };
  }
  return { address, verified: false, why: `${authserv} could not confirm the sender` };
}

// One message as the assistant will see it, plus whether it is family mail.
export function readMessage(raw, { family = [], authserv, uid } = {}) {
  const msg = split(raw), check = senderCheck(msg, { authserv });
  const from = words(msg.get('from')), name = tidy(from.replace(/<[^>]*>\s*$/, '').replace(/^"|"$/g, ''), 60) || check.address;
  const known = family.map((a) => String(a).toLowerCase()).includes(check.address);
  const isFamily = known && check.verified;
  return { id: `mail-${uid ?? 0}`, from: name, address: check.address, subject: tidy(words(msg.get('subject')), 200) || '(no subject)', body: tidy(text(msg), 4000),
    family: isFamily, sender: isFamily ? check.why : known ? `claims a family address, but ${check.why}` : 'not in the family address book' };
}

// The inbox the home service serves. Fetched at most once every `cacheMs`, so a burst of reads
// by the assistant is one visit to the mail provider.
export function mailboxInbox(cfg, { fetch = fetchRaw, clock = () => Date.now() } = {}) {
  let at = -Infinity, last = [];
  return async () => {
    if (clock() - at < (cfg.cacheMs ?? 15_000)) return last;
    const raws = await fetch(cfg);
    last = raws.map(({ uid, raw }) => readMessage(raw, { family: cfg.family, authserv: cfg.authserv, uid })).filter((m) => !(cfg.ignore ?? []).some((x) => m.address === x || m.address.endsWith(`@${x}`)));
    at = clock(); return last;
  };
}

// ---- Sending a family message as a real email (SMTP over TLS) ----
// Only ever to an address in the family address book: the home service passes the address,
// never the assistant.
export async function sendMail({ host, port = 465, secure = true, user, pass, from = user, to, subject, text: body, now = new Date() }) {
  if (/[\r\n<>]/.test(`${to}${from}${subject}`)) throw new Error('bad address or subject');
  const sock = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
  sock.setTimeout(20_000, () => sock.destroy(new Error('mail server timed out')));
  let buf = '', wake = null, failed = null;
  sock.on('data', (c) => { buf += c; wake?.(); }); sock.on('error', (e) => { failed = e; wake?.(); }); sock.on('close', () => { failed ??= new Error('closed'); wake?.(); });
  const reply = async () => { for (;;) { const m = buf.match(/^(?:\d{3}-[^\n]*\n)*(\d{3}) [^\n]*\n/); if (m) { buf = buf.slice(m[0].length); return Number(m[1]); } if (failed) throw failed; await new Promise((ok) => { wake = () => { wake = null; ok(); }; }); } };
  const step = async (line, want) => { if (line != null) sock.write(`${line}\r\n`); const code = await reply(); if (code !== want) throw new Error(`mail server answered ${code}`); };
  try {
    await step(null, 220); await step('EHLO latch.local', 250);
    await step(`AUTH PLAIN ${Buffer.from(`\0${user}\0${String(pass).replace(/\s+/g, '')}`).toString('base64')}`, 235);
    await step(`MAIL FROM:<${from}>`, 250); await step(`RCPT TO:<${to}>`, 250); await step('DATA', 354);
    const safe = String(body).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    await step([`From: <${from}>`, `To: <${to}>`, `Subject: ${subject}`, `Date: ${now.toUTCString().replace('GMT', '+0000')}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', safe, '.'].join('\r\n'), 250);
    sock.write('QUIT\r\n');
  } finally { sock.destroy(); }
}

// Settings live outside the repo's tracked files: .openshell/mailbox.json, and the app password
// alone in .openshell/mailbox.pass (typed there by the owner; never printed, never in a recording).
import { existsSync, readFileSync } from 'node:fs';
export function mailboxConfig(root) {
  const f = `${root}.openshell/mailbox.json`, p = `${root}.openshell/mailbox.pass`;
  if (!existsSync(f) || !existsSync(p)) return null;
  const c = JSON.parse(readFileSync(f, 'utf8'));
  return { port: 993, secure: true, days: 3, max: 20, family: Object.values(c.people ?? {}), ...c, pass: readFileSync(p, 'utf8').trim() };
}

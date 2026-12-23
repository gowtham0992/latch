// Whether an address is one the guard was told not to trust. When a spelling is unclear, it is.
// Hosts. `*` stays within one label, `**` crosses them, as in OpenShell. A trailing dot, brackets
// and the way an IP address is written make no difference.
export const plainHost = (h) => {
  const s = String(h ?? '').trim().toLowerCase().replace(/^\[(.*)\]$/, '$1').replace(/\.$/, ''); if (!s.includes(':') && !/^(0x[\da-f]*|\d+)(\.(0x[\da-f]*|\d+)){0,3}$/.test(s)) return s;
  let ip; try { ip = new URL(`http://${s.includes(':') ? `[${s}]` : s}`).hostname.replace(/^\[|\]$/g, ''); } catch { return s; }
  const v4 = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(ip); if (!v4) return ip;   // an IPv4 address inside an IPv6 one
  const [a, b] = v4.slice(1).map((x) => parseInt(x, 16)); return [a >> 8, a & 255, b >> 8, b & 255].join('.');
};
const hostRe = (p) => new RegExp(`^${plainHost(p).split('**').map((x) => x.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^.]*')).join('.+')}$`, 's');
export const hostMatches = (pattern, host) => hostRe(pattern).test(plainHost(host));
// Whether one host could match both patterns.
export function hostsOverlap(a, b) {
  const cut = (p) => plainHost(p).match(/\*\*|\*|[^*]/g) ?? [], x = cut(a), y = cut(b), seen = new Map();
  const go = (i, j) => {
    const k = i * 1000 + j; if (seen.has(k)) return seen.get(k); seen.set(k, false);
    const p = x[i], q = y[j], wild = (t) => t === '*' || t === '**', takes = (t, c) => c !== undefined && (t === '**' || c !== '.');
    const r = (p === undefined && q === undefined) || (wild(p) && go(i + 1, j)) || (wild(q) && go(i, j + 1)) || (wild(p) && q !== undefined && !wild(q) && takes(p, q) && go(i, j + 1)) || (wild(q) && p !== undefined && !wild(p) && takes(q, p) && go(i + 1, j)) || (p !== undefined && !wild(p) && p === q && go(i + 1, j + 1));
    seen.set(k, Boolean(r)); return Boolean(r);
  };
  return go(0, 0);
}

// Paths. The guard can't know which spelling the other side will act on (`/a%2Fb`, `/a//../b`,
// `/%61/b`, `/a;v=1/b`, `/a#/b`, `/a\b`), so it tries each one, and a path is untrusted if any is.
const LONG = 4096, unescape1 = (s, keep) => s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => (keep ? run.split(/(%2f|%5c)/i).map((x, i) => (i % 2 ? x : bytes(x))).join('') : bytes(run)));
const bytes = (run) => new TextDecoder().decode(Uint8Array.from(run.slice(1).split('%'), (h) => parseInt(h, 16)));
const segments = (s, { drop, params, slash, dots }) => { const out = []; for (const raw of s.split(slash ? /[/\\]/ : '/').slice(1)) { const x = params ? raw.replace(/;.*$/s, '') : raw; if (dots && x === '..') out.pop(); else if ((dots && x === '.') || (drop && !x)) continue; else out.push(x); } return out.filter(Boolean); };
export function spellings(path) {
  let level = new Set([`/${String(path ?? '').replace(/^\/+/, (m) => m.slice(1))}`.toLowerCase()]); const all = new Set(level);
  for (let i = 0; i < 3; i++) { level = new Set([...level].flatMap((s) => [unescape1(s, true).toLowerCase(), unescape1(s, false).toLowerCase()])); for (const s of level) all.add(s); }
  for (const s of [...all]) if (s.includes('#')) all.add(s.slice(0, s.indexOf('#')));
  // Both ways only where it makes a difference.
  const both = (s, x) => (s.includes(x) ? [true, false] : [true]), out = new Map();
  for (const s of all) for (const drop of both(s, '//')) for (const params of both(s, ';')) for (const slash of both(s, '\\')) for (const dots of both(s, '.')) { const g = segments(s, { drop, params, slash, dots }); out.set(g.join('/'), g); }
  return [...out.values()];
}
// `/issues.json` is often the same page as `/issues`.
const bare = (g) => { const last = g.at(-1), m = last && /^(.+)\.[a-z0-9]{1,8}$/s.exec(last); return m ? [g, [...g.slice(0, -1), m[1]]] : [g]; };
// One segment, `*` for any run of characters. No regular expression: a long path can't make it slow.
const part = (p, s) => { let i = 0, j = 0, star = -1, mark = 0; while (j < s.length) { if (p[i] === '*') { star = i++; mark = j; } else if (i < p.length && p[i] === s[j]) { i++; j++; } else if (star >= 0) { i = star + 1; j = ++mark; } else return false; } while (p[i] === '*') i++; return i === p.length; };
// `*` is one path segment and a whole-segment `**` is any number of them, none included.
const fits = (pat, seg) => { let row = new Array(seg.length + 1).fill(false); row[0] = true; for (const p of pat) { const next = new Array(seg.length + 1).fill(false); if (p === '**') { let on = false; for (let j = 0; j <= seg.length; j++) { on ||= row[j]; next[j] = on; } } else for (let j = 0; j < seg.length; j++) next[j + 1] = row[j] && part(p, seg[j]); row = next; } return row[seg.length]; };
const patterns = new Map(), patternOf = (p) => { if (!patterns.has(p)) { if (patterns.size > 500) patterns.clear(); patterns.set(p, spellings(p)); } return patterns.get(p); };
// A path too long to check, or with an escape that isn't one, is untrusted: Latch can't say what it is.
const said = (path) => { const p = String(path ?? ''); return p.length > LONG || /%(?![0-9a-f]{2})/i.test(p) ? null : spellings(p).flatMap(bare); };
export const under = (pattern, path, ways = said(path)) => pattern == null || !ways || patternOf(pattern).some((pat) => ways.some((seg) => fits(pat, seg)));
// The other way round: a part of an untrusted host that only its owner can write, such as the files
// of your own repository. Here every spelling has to fit, and a query string never does, because it
// can ask for something else (`?ref=` a stranger's pull request).
export const isTrusted = (list, t) => { const p = String(t.path ?? ''); if (!list?.length || t.query || t.override || /^wss?$/i.test(t.scheme ?? '') || p.length > LONG || /%(?![0-9a-f]{2})/i.test(p)) return false; const ways = spellings(p); return list.some((u) => plainHost(u.host) === plainHost(t.host) && (u.port == null || Number(u.port) === Number(t.port)) && ways.every((seg) => patternOf(u.path).some((pat) => fits(pat, seg)))); };
export const isUntrusted = (list, t) => { const here = list.filter((u) => hostMatches(u.host, t.host) && (u.port == null || Number(u.port) === Number(t.port))); if (!here.length) return false; const ways = said(t.path); return here.some((u) => under(u.path, t.path, ways)); };

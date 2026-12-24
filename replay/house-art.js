// The pictures in the film: Mum's house cut open like a doll's house, her assistant, the strangers
// outside, and the brass bolt. Every function returns SVG for one moment; nothing here keeps state.
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, p) => a + (b - a) * p;
const ease = (p) => { p = clamp(p); return p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2; };
const out = (p) => 1 - (1 - clamp(p)) ** 3;
const back = (p) => { p = clamp(p); const c = 1.9; return p === 0 ? 0 : 1 + (c + 1) * (p - 1) ** 3 + c * (p - 1) ** 2; };
const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const R = (x, y, w, h, r, f, e = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${f}" ${e}/>`;
const C = (x, y, r, f, e = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" ${e}/>`;
const P = (d, f = 'none', e = '') => `<path d="${d}" fill="${f}" ${e}/>`;
const L = (d, s, w, e = '') => `<path d="${d}" fill="none" stroke="${s}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${e}/>`;
const T = (x, y, s, size, f, e = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${f}" ${e}>${esc(s)}</text>`;
const G = (tr, inner, e = '') => `<g transform="${tr}" ${e}>${inner}</g>`;
const B = 'font-weight="700"', X = 'font-weight="800"', MID = 'text-anchor="middle"', MONO = 'font-family="ui-monospace,SF Mono,Menlo,monospace"';
const INK = '#0f2f2d', NIGHT = '#0a2321', BRASS = '#e5b552', BRICK = '#c0392b', GREEN = '#1f8a63', PAPER = '#fffdf8', CREAM = '#f6ecd9';

const ROOMS = {
  contacts: { x: 482, y: 318, w: 231, h: 252, name: 'Her contacts', wall: '#efd9b8' },
  calendar: { x: 723, y: 318, w: 231, h: 252, name: 'Her calendar', wall: '#d8e6d2' },
  bills: { x: 964, y: 318, w: 231, h: 252, name: 'Her bills', wall: '#ead7dc' },
  email: { x: 1205, y: 318, w: 233, h: 252, name: 'Her email', wall: '#cfe0e8' },
  tablets: { x: 482, y: 586, w: 270, h: 294, name: 'Her medicine', wall: '#f3e4b9' },
  living: { x: 762, y: 586, w: 396, h: 294, name: '', wall: '#eccda9' },
  door: { x: 1168, y: 586, w: 270, h: 294, name: 'Her front door', wall: '#d5e0d3' },
};
const mid = (id) => { const r = ROOMS[id]; return [r.x + r.w / 2, r.y + r.h / 2]; };

function mum(t, mood = 'happy', ping = 0) {
  const blink = (t % 4.3) < 0.13 ? 0.12 : 1, bob = Math.sin(t * 1.3) * 1.6;
  const eye = (x) => `<ellipse cx="${x}" cy="160" rx="4.6" ry="${5.4 * blink}" fill="#1d1a16"/>`;
  const mouth = mood === 'happy' ? 'M184 190 Q200 203 216 190' : mood === 'worry' ? 'M186 197 Q200 188 214 197' : 'M188 194 L212 194';
  return R(96, 150, 208, 250, 26, '#8b6f4e') + R(112, 166, 176, 220, 18, '#9c7f5b')
    + P('M108 400 C104 300 128 246 200 246 C272 246 296 300 292 400 Z', '#b04a38') + P('M176 248 L200 292 L224 248 Z', '#f3ead9') + R(184, 206, 32, 50, 14, '#e9bd97')
    + G(`translate(0 ${bob})`, C(200, 72, 27, '#cfc8bd') + P('M134 158 C124 96 156 80 200 80 C244 80 276 96 266 158 C262 120 240 108 200 108 C160 108 138 120 134 158 Z', '#d8d2c8') + C(200, 158, 64, '#f0c9a4')
      + P('M137 150 C138 106 168 92 200 92 C232 92 262 106 263 150 C246 128 228 118 200 118 C172 118 154 128 137 150 Z', '#d8d2c8') + C(158, 176, 9, '#eaa98c', 'opacity=".55"') + C(242, 176, 9, '#eaa98c', 'opacity=".55"')
      + eye(177) + eye(223) + '<g fill="none" stroke="#1d1a16" stroke-width="3.4"><circle cx="177" cy="160" r="17"/><circle cx="223" cy="160" r="17"/><path d="M194 158 Q200 153 206 158"/><path d="M160 156 L140 150"/><path d="M240 156 L260 150"/></g>'
      + L(mouth, '#1d1a16', 3.4))
    + L('M118 300 C96 340 120 372 176 366', '#b04a38', 40) + L('M282 300 C304 340 280 372 224 366', '#b04a38', 40)
    + (ping ? C(200, 358, 60 + 20 * Math.sin(t * 9), '#fff3c9', `opacity="${0.5 * ping}"`) : '')
    + R(172, 312, 56, 92, 10, '#1d1a16') + R(178, 320, 44, 72, 5, ping ? '#fff7dc' : '#f3ead9') + R(183, 340, 28, 5, 2.5, '#cdbfa6') + R(183, 350, 34, 5, 2.5, '#cdbfa6') + C(172, 368, 15, '#f0c9a4') + C(228, 368, 15, '#f0c9a4');
}

// Her assistant. mood: ok, fooled (big eager eyes), stopped (surprised), busy.
function robot(t, mood = 'ok', dot = '#e07b2c') {
  const blink = ((t + 1.7) % 3.7) < 0.12 ? 0.15 : 1, hop = mood === 'busy' ? Math.abs(Math.sin(t * 7)) * -7 : Math.sin(t * 2) * 1.5;
  const er = mood === 'fooled' ? 13 : mood === 'stopped' ? 8 : 10;
  const mouth = mood === 'stopped' ? 'M84 108 Q90 101 96 108' : mood === 'fooled' ? 'M76 103 Q90 117 104 103' : 'M80 106 Q90 112 100 106';
  return G(`translate(0 ${hop})`, L('M90 34 L90 12', '#1d1a16', 5) + C(90, 11, 9 + (mood === 'busy' ? 2 * Math.sin(t * 14) : 0), dot) + R(20, 34, 140, 112, 30, PAPER, 'stroke="#1d1a16" stroke-width="5"') + R(38, 54, 104, 66, 20, '#1d1a16')
    + `<ellipse cx="70" cy="86" rx="${er}" ry="${er * blink}" fill="#fffdf8"/><ellipse cx="110" cy="86" rx="${er}" ry="${er * blink}" fill="#fffdf8"/>` + L(mouth, PAPER, 3.5)
    + R(2, 76, 18, 34, 9, '#1d1a16') + R(160, 76, 18, 34, 9, '#1d1a16') + R(52, 146, 22, 26, 9, '#1d1a16') + R(106, 146, 22, 26, 9, '#1d1a16'));
}

// Someone outside in the snow with a phone. x, y is where they stand.
function stranger(x, y, s, glow, t = 0) {
  const sway = Math.sin(t * 0.9 + x) * 1.2;
  return G(`translate(${x} ${y}) scale(${s}) rotate(${sway * 0.5})`, C(0, -84, 74, 'url(#phoneglow)', `opacity="${glow}"`)
    + P('M-48 4 C-54 -76 -38 -122 0 -126 C38 -122 54 -76 48 4 Z', '#04100f') + P('M-36 -112 C-44 -168 -22 -190 0 -190 C22 -190 44 -168 36 -112 C24 -100 -24 -100 -36 -112 Z', '#061716')
    + `<ellipse cx="0" cy="-142" rx="22" ry="26" fill="#010807"/><ellipse cx="0" cy="-132" rx="17" ry="17" fill="#9fdcf5" opacity="${0.28 * glow}"/>`
    + L('M-34 -70 C-30 -48 -18 -52 -8 -66', '#04100f', 17) + L('M34 -70 C30 -48 18 -52 8 -66', '#04100f', 17) + R(-12, -92, 24, 40, 4, glow > 0.05 ? '#cfefff' : '#12302e', `opacity="${0.35 + 0.65 * glow}"`));
}

// Robin, on the other end of the line.
function robin(t) {
  const blink = (t % 3.9) < 0.12 ? 0.12 : 1, bob = Math.sin(t * 1.6) * 3;
  return C(0, 0, 150, '#ffe3a1') + `<clipPath id="rb"><circle cx="0" cy="0" r="150"/></clipPath><g clip-path="url(#rb)">` + G(`translate(0 ${bob})`, P('M-120 170 C-116 86 -60 66 0 66 C60 66 116 86 120 170 Z', '#2f7462') + R(-20, 34, 40, 50, 18, '#c98d62') + P('M-78 -4 C-92 -96 -44 -122 2 -122 C56 -122 92 -92 80 6 C82 44 66 62 58 66 L58 -10 L-58 -10 L-58 66 C-72 58 -80 34 -78 -4 Z', '#4a2f22')
    + C(0, -14, 62, '#dba077') + P('M-62 -20 C-60 -76 -30 -84 6 -84 C44 -84 62 -62 62 -20 C44 -34 26 -52 14 -62 C-8 -40 -36 -26 -62 -20 Z', '#4a2f22') + C(-36, 6, 9, '#d07f5f', 'opacity=".5"') + C(36, 6, 9, '#d07f5f', 'opacity=".5"')
    + `<ellipse cx="-22" cy="-14" rx="5.500" ry="${6.5 * blink}" fill="#1d1a16"/><ellipse cx="22" cy="-14" rx="5.500" ry="${6.5 * blink}" fill="#1d1a16"/>` + P('M-22 12 Q0 38 22 12 Q0 20 -22 12 Z', '#fff', 'stroke="#1d1a16" stroke-width="3" stroke-linejoin="round"') + L('M-44 76 C-20 96 20 96 44 76', '#e5b552', 26)) + '</g>';
}

function toggle(x, y, on, s = 1) {
  return G(`translate(${x} ${y}) scale(${s})`, R(0, 0, 58, 30, 15, on ? GREEN : BRICK) + C(on ? 43 : 15, 15, 11, '#fff'));
}
// A value that turns into another: p 0 = the old one, 1 = the new one.
const swap = (x, y, a, b, p, size, bad, e = '') => p <= 0 ? T(x, y, a, size, INK, e) : `<g opacity="${clamp(1 - p * 2)}">${T(x, y, a, size, INK, e)}</g><g opacity="${clamp(p * 2 - 1)}">${T(x, y, b, size, bad ? BRICK : GREEN, `${e} font-weight="800"`)}</g>`;

// Each room at its own origin. v holds what's written in it, with p for how far a change has got.
const INSIDE = {
  contacts: (v, t) => R(0, 226, 231, 26, 0, '#b98b5e') + R(26, 34, 180, 108, 12, PAPER, 'stroke="#c9ae82" stroke-width="5"') + C(62, 74, 20, '#7fa99f') + T(62, 81, 'R', 20, '#fff', `${B} ${MID}`) + T(92, 80, 'Robin', 25, INK, B)
    + swap(116, 122, '555-0101', '555-0142', v.number ?? 0, 25, true, `${MONO} ${MID} font-weight="700"`)
    + R(40, 186, 150, 10, 4, '#8a5f3a') + R(52, 196, 10, 32, 2, '#8a5f3a') + R(168, 196, 10, 32, 2, '#8a5f3a') + R(66, 168, 58, 20, 8, '#c0503d') + L('M62 164 Q95 146 128 164', '#a53f2f', 11) + R(156, 168, 5, 18, 2, '#7d5a35') + P('M142 170 L176 170 L169 150 L149 150 Z', '#f6d88a'),
  calendar: (v, t) => { const d = v.dinner ?? 0; return R(0, 226, 231, 26, 0, '#a98a63') + R(26, 24, 180, 176, 8, PAPER, 'stroke="#b9c8b0" stroke-width="4"') + R(26, 24, 180, 34, 8, '#a53f2f') + T(116, 48, 'December', 20, '#fff', `${B} ${MID}`)
    + R(38, 70, 156, 54, 8, '#e3f1e9') + T(48, 92, 'Thu 24  Dinner', 17, INK, B) + swap(48, 114, '5:00 PM', '6:00 PM', d, 18, false, B)
    + R(38, 134, 156, 54, 8, v.dentist > 0 ? '#fbe2de' : '#eef0f2') + T(48, 156, 'Tue 29  Dentist', 17, INK, B) + swap(48, 178, '10:30 AM', 'Mon 28, 9 AM', v.dentist ?? 0, 18, true, B); },
  bills: (v, t) => R(0, 226, 231, 26, 0, '#9c7b6a') + R(18, 188, 196, 12, 4, '#7d5a48') + R(30, 200, 10, 28, 2, '#7d5a48') + R(190, 200, 10, 28, 2, '#7d5a48') + G('rotate(-2 116 100)', R(36, 26, 160, 158, 6, PAPER, 'stroke="#d9c3ca" stroke-width="3"') + T(50, 56, 'Northside Gas', 20, INK, B) + L('M50 68 L182 68', '#d9c3ca', 3) + T(50, 94, 'Pays account', 16, '#6a5a5f') + swap(116, 128, '0000-1111', '0000-9944', v.bill ?? 0, 24, true, `${MONO} ${MID} font-weight="700"`) + T(50, 166, '$84.20', 22, INK, B)) ,
  email: (v, t) => R(0, 226, 233, 26, 0, '#8d8a78') + R(18, 188, 196, 12, 4, '#6d6250') + R(30, 200, 10, 28, 2, '#6d6250') + R(190, 200, 10, 28, 2, '#6d6250') + R(42, 62, 150, 106, 8, '#22403d') + R(50, 70, 134, 90, 3, PAPER) + P('M32 168 L202 168 L212 186 L22 186 Z', '#41605d')
    + T(60, 92, 'Inbox', 19, INK, B) + R(60, 102, 112, 14, 4, '#d9ede3') + R(60, 122, 112, 14, 4, v.mail ? '#fbd9d4' : '#e6ecec') + R(60, 142, 80, 10, 4, '#e6ecec'),
  tablets: (v, t) => R(0, 262, 270, 32, 0, '#c9a06a') + R(0, 196, 176, 66, 0, '#e8f0ea') + R(0, 190, 184, 12, 3, '#8a6a42') + L('M58 202 L58 262 M118 202 L118 262', '#c5d3ca', 3)
    + R(192, 92, 70, 170, 10, '#f4f7f6', 'stroke="#c7d2cf" stroke-width="4"') + L('M192 150 L262 150', '#c7d2cf', 4) + G('rotate(3 227 120)', R(202, 98, 50, 46, 2, '#fff6c9') + T(207, 113, 'Bread', 11, INK, B) + T(207, 125, 'Tea', 11, INK, B) + `<g opacity="${v.milk ?? 0}">${T(207, 137, 'milk', 12, GREEN, X)}</g>`)
    + R(14, 30, 166, 104, 12, PAPER, 'stroke="#d8c488" stroke-width="4"') + T(28, 58, 'Blood pressure', 20, INK, B) + T(28, 80, 'tablet, 8:00', 17, '#5a6b69') + toggle(28, 92, (v.pill ?? 0) < 0.5, 1) + T(98, 114, (v.pill ?? 0) < 0.5 ? 'ON' : 'OFF', 22, (v.pill ?? 0) < 0.5 ? GREEN : BRICK, X)
    + [0, 1, 2, 3, 4, 5, 6].map((i) => R(22 + i * 20, 170, 18, 20, 3, i < 3 ? '#cfe0e8' : '#8fb7cc') + (i >= 3 ? C(31 + i * 20, 180, 4, '#fff') : '')).join(''),
  living: (v, t) => { const bulbs = ['#e5b552', '#c0392b', '#7fd1b9', '#f3f0e0'];
    return R(0, 262, 396, 32, 0, '#a5714a') + `<ellipse cx="250" cy="280" rx="130" ry="12" fill="#c0503d" opacity=".55"/>`
      + R(16, 40, 92, 104, 6, '#17413e', 'stroke="#fffdf8" stroke-width="7"') + L('M62 40 L62 144 M16 92 L108 92', PAPER, 4) + C(86, 62, 9, '#f6ecd9')
      + R(66, 246, 18, 22, 2, '#7d5a35') + P('M75 84 L30 160 L52 160 L20 210 L44 210 L10 252 L140 252 L106 210 L130 210 L98 160 L120 160 Z', '#1f6b4d') + P('M75 66 l6 13 14 1 -11 9 4 14 -13 -8 -13 8 4 -14 -11 -9 14 -1 Z', BRASS)
      + [[62, 130], [88, 146], [56, 176], [98, 190], [72, 206], [40, 226], [112, 232], [82, 236]].map(([x, y], i) => C(x, y, 5, bulbs[i % 4], `opacity="${0.45 + 0.55 * Math.abs(Math.sin(t * 1.8 + i * 1.3))}"`)).join('')
      + G('translate(150 22) scale(.62)', mum(t, v.mum ?? 'happy', v.ping ?? 0)); },
  door: (v, t) => R(0, 262, 270, 32, 0, '#8f8a6e') + R(134, 44, 124, 218, 8, '#7d5a35') + R(142, 52, 108, 210, 4, '#24574a') + R(154, 66, 84, 70, 4, '#17413e', 'stroke="#2f7462" stroke-width="4"') + R(154, 150, 84, 98, 4, '#1d4a3f')
    + C(196, 102, 25, 'none', 'stroke="#3b9168" stroke-width="11"') + P('M184 124 l12 -7 12 7 -4 14 -8 -7 -8 7 Z', '#c0392b') + C(240, 166, 6, BRASS)
    + G('rotate(-2 66 100)', R(12, 32, 112, 168, 8, '#b98b5e') + R(20, 48, 96, 142, 4, PAPER) + R(44, 26, 48, 18, 5, '#8c9896') + T(28, 72, 'Door list', 19, INK, B) + L('M28 80 L106 80', '#d8cdb8', 2)
      + `<g opacity="${v.sam ?? 0}">${T(28, 106, 'Sam', 20, GREEN, X)}${T(28, 126, '3 to 4 PM', 16, '#41605d')}</g><g opacity="${v.lee ?? 0}">${T(28, 156, 'Lee', 20, BRICK, X)}${T(28, 176, '5 to 7 PM', 16, BRICK)}</g>`),
};

function bolt(x, y, w, h, shut = 1) {
  // The bolt itself: a brass bar with a knob, sliding from the left into its keeper.
  const len = w * 0.86, off = -(1 - shut) * len * 0.92;
  return `<g filter="url(#soft)">` + `<clipPath id="bc${Math.round(x)}_${Math.round(y)}"><rect x="${x - h}" y="${y - h * 2}" width="${w + h * 2}" height="${h * 5}"/></clipPath><g clip-path="url(#bc${Math.round(x)}_${Math.round(y)})">`
    + G(`translate(${off} 0)`, R(x + w * 0.05, y, len, h, h / 2, 'url(#brass)', 'stroke="#8a6215" stroke-width="2"') + R(x + w * 0.07, y + h * 0.16, len * 0.94, h * 0.2, h * 0.1, '#fff3cf', 'opacity=".55"') + C(x + w * 0.5, y + h / 2, h * 0.72, 'url(#brass)', 'stroke="#8a6215" stroke-width="2.500"') + C(x + w * 0.5 - h * 0.18, y + h * 0.3, h * 0.2, '#fff3cf', 'opacity=".7"'))
    + '</g>' + R(x + w * 0.16, y - h * 0.32, h * 0.66, h * 1.64, h * 0.16, '#17413e') + R(x + w * 0.78, y - h * 0.32, h * 0.66, h * 1.64, h * 0.16, '#17413e') + '</g>';
}

// The whole house. st.light, st.bad and st.safe are 0 to 1 per room; st.v is what's written in them.
function house(st, t) {
  const light = (id) => st.light?.[id] ?? st.all ?? 1, bad = (id) => st.bad?.[id] ?? 0, safe = (id) => st.safe?.[id] ?? st.safeAll ?? 0;
  let s = '';
  // chimney and smoke
  s += R(1240, 150, 62, 100, 4, '#7a3b30') + R(1232, 140, 78, 18, 4, '#f4f8f7');
  for (let i = 0; i < 5; i++) { const p = (t * 0.16 + i / 5) % 1; s += C(1270 + Math.sin(p * 6 + i) * 16 + p * 44, 134 - p * 110, 10 + p * 20, '#dfeceb', `opacity="${0.28 * (1 - p)}"`); }
  // roof, with snow along it
  s += P('M430 312 L960 84 L1490 312 Z', '#7a3b30') + P('M430 312 L960 84 L1490 312 L1462 318 L960 112 L458 318 Z', '#f4f8f7') + P('M430 306 Q470 340 520 318 Q600 340 660 318 Q760 338 840 318 Q960 340 1060 318 Q1160 338 1260 318 Q1360 340 1420 318 Q1460 338 1490 306 L1490 300 L430 300 Z', '#f4f8f7');
  s += C(960, 214, 34, '#17413e', 'stroke="#f4f8f7" stroke-width="8"') + L('M960 182 L960 246 M928 214 L992 214', '#f4f8f7', 5);
  // walls
  s += R(466, 306, 988, 586, 6, '#5d3a2e') + R(472, 312, 976, 574, 2, '#f1e4cd');
  for (const [id, r] of Object.entries(ROOMS)) {
    const b = bad(id), l = light(id), k = safe(id);
    s += `<clipPath id="rc_${id}"><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="6"/></clipPath><g clip-path="url(#rc_${id})">` + R(r.x, r.y, r.w, r.h, 6, r.wall) + G(`translate(${r.x} ${r.y})`, INSIDE[id](st.v ?? {}, t))
      + (b ? R(r.x, r.y, r.w, r.h, 6, '#c0392b', `opacity="${b * (0.2 + 0.06 * Math.sin(t * 9))}"`) : '') + (l < 1 ? R(r.x, r.y, r.w, r.h, 6, '#06201f', `opacity="${(1 - l) * 0.86}"`) : '') + '</g>'
      + (b ? R(r.x + 3, r.y + 3, r.w - 6, r.h - 6, 5, 'none', `stroke="${BRICK}" stroke-width="7" opacity="${b}"`) : '') + (k ? R(r.x + 3, r.y + 3, r.w - 6, r.h - 6, 5, 'none', `stroke="${BRASS}" stroke-width="6" opacity="${k}"`) : '');
  }
  // lights along the eaves
  for (let i = 0; i < 25; i++) { const x = 486 + i * 39.500, y = 308 + Math.abs(Math.sin(i * 1.57)) * 10; s += C(x, y, 5, ['#e5b552', '#e0604f', '#8fe0c6'][i % 3], `opacity="${0.4 + 0.6 * Math.abs(Math.sin(t * 1.4 + i))}"`); }
  if (st.robot) s += G(`translate(${st.robot.x - 90 * (st.robot.s ?? 0.62)} ${st.robot.y - 172 * (st.robot.s ?? 0.62)}) scale(${st.robot.s ?? 0.62})`, robot(t, st.robot.mood, st.robot.dot), `opacity="${st.robot.o ?? 1}"`);
  if (st.bolt != null && st.bolt > 0) s += bolt(452, 562, 1016, 30, st.bolt);
  return s;
}

function sky(t, o = {}) {
  let s = R(-900, -700, 3900, 2600, 0, 'url(#night)');
  for (let i = 0; i < 90; i++) s += C(-700 + hash(i) * 3400, -600 + hash(i + 200) * 1150, 0.8 + hash(i + 400) * 1.8, '#eaf6f4', `opacity="${0.25 + 0.6 * Math.abs(Math.sin(t * 0.7 + i))}"`);
  s += C(230, 150, 58, '#f7efd6') + C(230, 150, 110, '#f7efd6', 'opacity=".08"');
  s += P('M-900 800 C-300 640 200 740 620 700 C1100 650 1500 760 1900 690 C2300 630 2700 740 3000 700 L3000 1900 L-900 1900 Z', '#24504c');
  for (let i = 0; i < 9; i++) { const x = [-380, -160, 20, 380, 1530, 1700, 1890, 2050, 2240][i], h = 120 + hash(i + 9) * 90, y = 812; s += P(`M${x} ${y - h} L${x - h * 0.33} ${y} L${x + h * 0.33} ${y} Z`, '#143b37') + P(`M${x} ${y - h} L${x - h * 0.12} ${y - h * 0.64} L${x + h * 0.12} ${y - h * 0.64} Z`, '#cfe3df'); }
  s += P('M-900 860 C-200 790 400 890 960 872 C1500 850 2000 890 3000 830 L3000 1900 L-900 1900 Z', '#dcebe8') + P('M-900 930 C0 880 700 960 1300 930 C1900 900 2400 960 3000 910 L3000 1900 L-900 1900 Z', '#c9dfdb');
  // Robin's place, down the road
  s += G('translate(120 792)', P('M-14 0 L62 -58 L138 0 Z', '#5d3a2e') + P('M-14 0 L62 -58 L138 0 L128 4 L62 -44 L-4 4 Z', '#f4f8f7') + R(0, 0, 124, 82, 3, '#8b5a45') + R(18, 22, 34, 34, 3, '#ffe3a1', `opacity="${0.8 + 0.2 * Math.sin(t * 2)}"`) + R(76, 20, 32, 62, 3, '#5d3a2e') + (o.robin ? T(62, 112, 'Robin', 24, INK, `${B} ${MID}`) : ''));
  return s;
}
function snow(t, n = 130) { let s = ''; for (let i = 0; i < n; i++) { const sp = 26 + hash(i) * 60, r = 1.2 + hash(i + 50) * 3; const y = (hash(i + 100) * 1140 + t * sp) % 1140 - 30, x = hash(i + 150) * 1980 - 30 + Math.sin(t * 0.6 + i) * 18; s += C(x.toFixed(1), y.toFixed(1), r.toFixed(1), '#fff', `opacity="${0.25 + 0.5 * hash(i + 70)}"`); } return s; }
const DEFS = `<defs><linearGradient id="night" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#061a1c"/><stop offset=".45" stop-color="#0d3331"/><stop offset="1" stop-color="#1e4f4a"/></linearGradient>
<linearGradient id="brass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffdf8f"/><stop offset=".45" stop-color="#e5b552"/><stop offset="1" stop-color="#b17a1e"/></linearGradient>
<radialGradient id="phoneglow"><stop offset="0" stop-color="#bfeaff" stop-opacity=".75"/><stop offset="1" stop-color="#bfeaff" stop-opacity="0"/></radialGradient>
<radialGradient id="warm"><stop offset="0" stop-color="#ffd98a" stop-opacity=".55"/><stop offset="1" stop-color="#ffd98a" stop-opacity="0"/></radialGradient>
<filter id="soft" x="-20%" y="-60%" width="140%" height="260%"><feDropShadow dx="0" dy="7" stdDeviation="7" flood-color="#04100f" flood-opacity=".5"/></filter></defs>`;

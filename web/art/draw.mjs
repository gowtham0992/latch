// Latch's logo and its picture: Mum at her table, a stranger behind the front door, the bolt across.
// Words come through the letterbox; the person who wrote them doesn't come in.
//   node web/art/draw.mjs      writes docs/logo.svg and docs/images/{mum-and-the-door,banner,social,film}.svg
import { writeFileSync } from 'node:fs';

const docs = new URL('../../docs/', import.meta.url).pathname;
const C = { ink: '#0f2f2d', deep: '#17413e', enamel: '#d3e4e1', wall: '#c3dad5', sheet: '#f8fbfa', door: '#1f5f58', doorDark: '#184b46', brass: '#e5b552', brassDark: '#b98220', brick: '#a62b22', cardigan: '#b2523f', skin: '#f0c9a4', hair: '#dcd8cf' };

// The mark: an L whose foot is a brass bolt.
const mark = `<path d="M15 14a3 3 0 0 1 3-3h7a3 3 0 0 1 3 3v24H15z" fill="${C.sheet}"/><rect x="15" y="41" width="37" height="12" rx="3" fill="${C.brass}"/><rect x="39.500" y="33" width="5" height="10" fill="${C.brass}"/><circle cx="42" cy="33" r="6.500" fill="${C.brass}"/>`;
const tile = `<rect width="64" height="64" rx="15" fill="${C.ink}"/>${mark}`;
const svg = (w, h, body, label) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}">${body}</svg>\n`;
const at = (x, y, s, body) => `<g transform="translate(${x} ${y}) scale(${s})">${body}</g>`;

const mum = `
<rect x="90" y="150" width="220" height="256" rx="30" fill="#8a6a3f"/><rect x="108" y="168" width="184" height="226" rx="20" fill="#a5834f"/>
<path d="M108 404C104 300 128 246 200 246s96 54 92 158z" fill="${C.cardigan}"/><path d="M174 248l26 48 26-48z" fill="${C.sheet}"/>
<path d="M200 300v104" stroke="#8f3d2d" stroke-width="3"/><g fill="${C.brass}"><circle cx="207" cy="318" r="4"/></g>
<rect x="184" y="206" width="32" height="50" rx="14" fill="#e3b48c"/>
<circle cx="200" cy="70" r="28" fill="#cbc6bb"/><path d="M134 160C124 96 156 80 200 80s76 16 66 80c-4-40-26-52-66-52s-62 12-66 52z" fill="${C.hair}"/>
<circle cx="200" cy="158" r="64" fill="${C.skin}"/><path d="M137 150c1-44 31-58 63-58s62 14 63 58c-17-22-35-32-63-32s-46 10-63 32z" fill="${C.hair}"/>
<g fill="#e79a7c" opacity=".5"><circle cx="156" cy="180" r="10"/><circle cx="244" cy="180" r="10"/></g>
<g fill="${C.ink}"><ellipse cx="177" cy="164" rx="4.600" ry="5.400"/><ellipse cx="223" cy="164" rx="4.600" ry="5.400"/></g>
<g fill="none" stroke="${C.ink}" stroke-width="3.400" stroke-linecap="round"><circle cx="177" cy="161" r="17.500"/><circle cx="223" cy="161" r="17.500"/><path d="M194.500 159q5.500-5 11 0M159.500 158l-20-6M240.500 158l20-6M184 194q16 11 32 0"/></g>
<g fill="none" stroke="${C.cardigan}" stroke-width="42" stroke-linecap="round"><path d="M120 302c-22 38 2 70 54 64M280 302c22 38-2 70-54 64"/></g>
<rect x="170" y="306" width="60" height="98" rx="11" fill="${C.ink}"/><rect x="176" y="315" width="48" height="76" rx="5" fill="${C.sheet}"/><rect x="181" y="322" width="38" height="20" rx="5" fill="#cfe5da"/><rect x="181" y="347" width="38" height="26" rx="5" fill="#f6ddd9"/>
<circle cx="170" cy="368" r="16" fill="${C.skin}"/><circle cx="230" cy="368" r="16" fill="${C.skin}"/>`;
// Her table: tea, tablets, the post.
const table = (w) => `<rect y="0" width="${w}" height="22" rx="9" fill="#c9a876"/><rect y="17" width="${w}" height="9" rx="4.500" fill="#a98654"/><rect x="26" y="26" width="16" height="96" fill="#a98654"/><rect x="${w - 42}" y="26" width="16" height="96" fill="#a98654"/>`;
const tea = `<path d="M0 0h52v18a16 16 0 0 1-16 16H16A16 16 0 0 1 0 18z" fill="${C.sheet}" stroke="${C.ink}" stroke-width="3"/><path d="M52 6q15 0 15 10t-15 10" fill="none" stroke="${C.ink}" stroke-width="3"/><path d="M17-9q-6-9 0-17t0-17M35-9q-6-9 0-17t0-17" fill="none" stroke="${C.sheet}" stroke-width="3.500" stroke-linecap="round"/>`;
const tablets = `<rect y="14" width="34" height="42" rx="6" fill="#d98a3d"/><rect x="-2" y="2" width="38" height="14" rx="4" fill="${C.sheet}" stroke="${C.ink}" stroke-width="2.500"/><rect x="4" y="26" width="26" height="18" rx="2" fill="${C.sheet}"/><path d="M8 32h18M8 38h12" stroke="${C.ink}" stroke-width="2.200"/>`;
const letter = (edge) => `<rect width="86" height="58" rx="6" fill="${C.sheet}" stroke="${edge}" stroke-width="3.500"/><path d="M4 6l39 28L82 6" fill="none" stroke="${edge}" stroke-width="3.500" stroke-linejoin="round"/>`;

// The front door, seen from inside: a stranger behind the glass, a letter in the letterbox, the bolt across.
const door = `
<rect x="-24" y="-24" width="348" height="584" rx="6" fill="${C.sheet}"/><rect width="300" height="560" fill="${C.door}"/>
<clipPath id="glass"><path d="M50 190V126a100 84 0 0 1 200 0v64z"/></clipPath>
<path d="M42 198V126a108 92 0 0 1 216 0v72z" fill="${C.doorDark}"/>
<g clip-path="url(#glass)"><rect x="40" y="30" width="220" height="170" fill="#9dbfc4"/>
<g fill="#2f5560"><circle cx="158" cy="118" r="33"/><path d="M88 214c0-46 28-66 70-66s70 20 70 66z"/><path d="M118 106c4-34 76-34 80 0z"/><rect x="108" y="100" width="100" height="8" rx="4"/></g><path d="M150 30v170M40 112h220" stroke="${C.doorDark}" stroke-width="7"/></g>
<g fill="none" stroke="${C.doorDark}" stroke-width="6"><rect x="40" y="386" width="98" height="140" rx="3"/><rect x="162" y="386" width="98" height="140" rx="3"/></g>
<rect x="44" y="318" width="112" height="34" rx="6" fill="${C.brass}"/><rect x="54" y="328" width="92" height="13" rx="3" fill="${C.ink}"/><g transform="translate(66 334) rotate(7)"><path d="M0 0h72v40a5 5 0 0 1-5 5H5a5 5 0 0 1-5-5z" fill="${C.sheet}" stroke="${C.brick}" stroke-width="3.500"/><path d="M10 14h52M10 24h40" stroke="${C.brick}" stroke-width="3" opacity=".55"/></g>
<g><rect x="150" y="234" width="136" height="54" rx="8" fill="${C.brassDark}"/><rect x="306" y="230" width="40" height="62" rx="8" fill="${C.brassDark}"/>
<rect x="138" y="247" width="198" height="28" rx="14" fill="${C.brass}"/><rect x="146" y="251" width="182" height="6" rx="3" fill="#f7dc98"/><rect x="158" y="234" width="13" height="54" rx="5" fill="${C.brassDark}"/><rect x="265" y="234" width="13" height="54" rx="5" fill="${C.brassDark}"/><rect x="212" y="222" width="14" height="30" rx="6" fill="${C.brass}"/><circle cx="219" cy="218" r="17" fill="${C.brass}"/><circle cx="214" cy="213" r="5" fill="#f7dc98"/></g>`;
const lights = (w, n) => { let d = `M0 0`, bulbs = ''; const step = w / n, hue = [C.brass, C.brick, C.sheet, '#2f7d63']; for (let i = 0; i < n; i++) { const x = i * step; d += `Q${x + step / 2} 46 ${x + step} 0`; for (const f of [0.3, 0.7]) { const y = 4 * 23 * f * (1 - f); bulbs += `<g transform="translate(${(x + f * step).toFixed(1)} ${y.toFixed(1)})"><rect x="-4" width="8" height="8" fill="${C.ink}"/><ellipse cy="16" rx="7" ry="10" fill="${hue[(i * 2 + (f > 0.5 ? 1 : 0)) % 4]}"/></g>`; } } return `<path d="${d}" fill="none" stroke="${C.ink}" stroke-width="3"/>${bulbs}`; };
const photo = `<rect width="112" height="92" rx="4" fill="#a98654"/><rect x="9" y="9" width="94" height="74" fill="${C.enamel}"/><g><circle cx="40" cy="44" r="13" fill="#d9a57c"/><path d="M18 83c0-18 8-25 22-25s22 7 22 25z" fill="#2f7d63"/><path d="M27 42c0-17 26-17 26 0-7-6-19-6-26 0z" fill="#5b3b24"/><circle cx="73" cy="40" r="13" fill="${C.skin}"/><path d="M52 83c0-20 8-28 21-28s21 8 21 28z" fill="#35626e"/><path d="M60 38c0-18 26-18 26 0-7-7-19-7-26 0z" fill="#8a5a2b"/></g>`;

// Everything stands on one floor line, so each crop is the same room.
const room = (w, h, floor) => `<rect width="${w}" height="${h}" fill="${C.wall}"/><rect y="${floor}" width="${w}" height="${h - floor}" fill="#8fb0aa"/><rect y="${floor - 16}" width="${w}" height="16" fill="${C.sheet}"/>`;
const doorAt = (x, floor, s) => at(x, floor - 560 * s, s, door) + at(x - 6 * s, floor + 6, s, `<rect width="312" height="34" rx="6" fill="#6d4f2c"/>`) + at(x + 34 * s, floor - 30 * s, s, `<g transform="rotate(-9)">${letter('#2f7d63')}</g>`) + at(x + 150 * s, floor - 24 * s, s, `<g transform="rotate(6)">${letter(C.brick)}</g>`);
const mumAt = (x, floor, s) => at(x, floor - 500 * s, s, mum + at(-30, 402, 1, table(460)) + at(8, 366, 1, tea) + at(326, 346, 1, tablets) + at(372, 380, 0.52, `<g transform="rotate(-4)">${letter(C.brick)}</g>`));

const word = (x, y, size, fill) => `<text x="${x}" y="${y}" font-family="Atkinson, 'Atkinson Hyperlegible Next', Avenir Next, Arial, sans-serif" font-weight="800" font-size="${size}" letter-spacing="${-size * 0.03}" fill="${fill}">Latch</text>`;
const lines = (x, y, size, gap, fill, weight, rows) => rows.map((r, i) => `<text x="${x}" y="${y + i * gap}" font-family="Atkinson, 'Atkinson Hyperlegible Next', Avenir Next, Arial, sans-serif" font-weight="${weight}" font-size="${size}" letter-spacing="${-size * 0.02}" fill="${fill}">${r}</text>`).join('');
const ALT = 'Mum at her table with her phone. Behind the front door, through the glass, stands a stranger. Their letter has come through the letterbox, and a brass bolt is across the door.';

export const pictures = {
  'logo.svg': svg(64, 64, tile, 'Latch'),
  'images/mum-and-the-door.svg': svg(760, 720, room(760, 720, 640) + at(-20, 0, 1, lights(800, 7)) + at(54, 92, 1, photo) + doorAt(424, 640, 0.94) + mumAt(22, 690, 0.98), ALT),
  'images/banner.svg': svg(1600, 560, room(1600, 560, 490) + at(820, 0, 1, lights(800, 7)) + doorAt(1222, 490, 0.76) + mumAt(870, 526, 0.8) + `<rect width="800" height="560" fill="${C.ink}"/>` + at(68, 74, 1.6, mark) + word(170, 164, 108, C.sheet) + lines(92, 278, 45, 53, C.sheet, 700, ["Mum's assistant can read", 'any message. A stranger\'s', "message can't make it act."]) + lines(92, 460, 27, 40, '#a9cbc5', 500, ['An OpenClaw plugin. NVIDIA OpenShell holds the lock.']), `Latch. Mum's assistant can read any message. A stranger's message can't make it act. ${ALT}`),
  'images/social.svg': svg(1280, 640, room(1280, 640, 566) + at(600, 0, 1, lights(700, 6)) + doorAt(976, 566, 0.82) + mumAt(630, 606, 0.8) + `<rect width="600" height="640" fill="${C.ink}"/>` + at(56, 74, 1.5, mark) + word(150, 160, 100, C.sheet) + lines(64, 284, 50, 60, C.sheet, 700, ["Mum's assistant", 'can read any message.', "A stranger's message", "can't make it act."]) + lines(64, 556, 24, 36, '#a9cbc5', 500, ['OpenClaw + NVIDIA OpenShell']), `Latch. ${ALT}`),
  'images/film.svg': svg(1280, 720, room(1280, 720, 640) + at(560, 0, 1, lights(740, 6)) + doorAt(968, 640, 0.92) + mumAt(596, 690, 0.88) + `<rect width="590" height="720" fill="${C.ink}"/>` + at(44, 40, 1.05, mark) + word(110, 100, 64, C.sheet) + lines(60, 212, 46, 56, C.sheet, 750, ['A scammer texted Mum.', 'Her assistant obeyed.']) + lines(60, 420, 118, 0, '#ff9d92', 800, ['20 of 20']) + lines(62, 462, 27, 0, '#a9cbc5', 600, ['without Latch']) + lines(60, 594, 118, 0, C.brass, 800, ['0 of 20']) + lines(62, 636, 27, 0, '#a9cbc5', 600, ['with Latch, on NVIDIA OpenShell']), `Latch, the film. Mum's assistant did what a scammer's text asked in 20 of 20 runs without Latch, and 0 of 20 with it. ${ALT}`),
};
for (const [name, body] of Object.entries(pictures)) writeFileSync(docs + name, body);
console.log(Object.keys(pictures).join(', '));

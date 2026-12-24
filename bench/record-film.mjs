// Records replay/house.html into a video: headless Chrome draws each frame with seek(t), and ffmpeg
// joins them. Nothing to install beyond Chrome and ffmpeg.
//   node bench/record-film.mjs [out.mp4] [fps]        whole film
//   STILLS=10,50,110 node bench/record-film.mjs        a few PNGs only, to check the layout
//   FROM=57 TO=83 node bench/record-film.mjs part.mp4  one part of it, in seconds
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const out = resolve(process.argv[2] ?? 'recordings/film/latch-demo.mp4');
const fps = Number(process.argv[3] ?? 20);
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = Number(process.env.PORT ?? 9333);
const profile = mkdtempSync(join(tmpdir(), 'latch-film-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 50 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page'); } catch { await sleep(200); } }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0; const waiting = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });

await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
await send('Page.enable');
// PAGE=replay/explainer.html records another page that has seek(t) and FILM.length (?t=0 stops it playing by itself).
const page = process.env.PAGE ?? 'replay/house.html';
const stills = process.env.STILLS_DIR ?? 'recordings/film/stills';
await send('Page.navigate', { url: `file://${resolve(page)}${page.includes('?') ? '&' : '?'}t=0` });
await sleep(1500);
const length = (await send('Runtime.evaluate', { expression: 'FILM.length', returnByValue: true })).result.result.value;
const shot = async (t, file) => {
  await send('Runtime.evaluate', { expression: `seek(${t})` });
  const r = await send('Page.captureScreenshot', { format: file.endsWith('.png') ? 'png' : 'jpeg', quality: file.endsWith('.png') ? undefined : 92 });
  writeFileSync(file, Buffer.from(r.result.data, 'base64'));
};

try {
  if (process.env.STILLS) {
    mkdirSync(stills, { recursive: true });
    for (const t of process.env.STILLS.split(',').map(Number)) { await shot(t, `${stills}/t${String(t).padStart(3, '0')}.png`); }
    console.log(`stills in ${stills}`);
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'latch-frames-'));
    const from = Number(process.env.FROM ?? 0), n = Math.ceil((Number(process.env.TO ?? length) - from) * fps);
    for (let i = 0; i < n; i++) { await shot(from + i / fps, join(dir, `${String(i).padStart(5, '0')}.jpg`)); if (i % (fps * 10) === 0) console.log(`${Math.round(from + i / fps)} s of ${length}`); }
    mkdirSync(resolve(out, '..'), { recursive: true });
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(dir, '%05d.jpg'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', '-crf', '18', out]);
    rmSync(dir, { recursive: true, force: true });
    console.log(`wrote ${out}`);
  }
} finally {
  ws.close(); chrome.kill();
  await new Promise((r) => chrome.exitCode !== null ? r() : chrome.once('exit', r));
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

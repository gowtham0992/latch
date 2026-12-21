// Lays voice clips (recordings/film/voice/01.mp3 … 23.mp3) over the demo film, each at the moment
// its caption appears (from replay/film.html). A clip that would overlap the one before it is
// pushed later, and the script says by how much.
//   node bench/mix-voice.mjs [film.mp4] [out.mp4]
//   INTRO=1 node bench/mix-voice.mjs recordings/film/latch-film-with-intro-draft1.mp4 recordings/film/latch-film-voiced.mp4   (28 clips)
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const film = process.argv[2] ?? 'recordings/film/latch-demo-draft1.mp4';
const out = process.argv[3] ?? 'recordings/film/latch-demo-voiced.mp4';
const dir = 'recordings/film/voice';
const F = JSON.parse(readFileSync('replay/film.html', 'utf8').match(/const FILM = (\{.*?\});\n/s)[1]);
// INTRO=1: the film that opens with the animated intro (37 s): five intro lines, then the film's lines 37 s later.
const INTRO = process.env.INTRO ? { starts: [0, 8, 13.5, 20, 27], length: 37 } : { starts: [], length: 0 };
const starts = [...INTRO.starts, ...[...F.scenes.flatMap((s) => s.caps.map((c) => c.at)), F.outro].map((t) => t + INTRO.length)];

const files = readdirSync(dir).filter((f) => /^\d\d\.(mp3|wav|m4a)$/.test(f)).sort();
if (!files.length) { console.error(`No clips in ${dir}. Name them 01.mp3 to ${String(starts.length).padStart(2, '0')}.mp3.`); process.exit(1); }
const dur = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());

let free = 0; const placed = [];
for (const f of files) {
  const n = Number(f.slice(0, 2)); const want = starts[n - 1];
  if (want === undefined) { console.error(`${f}: the film has only ${starts.length} lines.`); process.exit(1); }
  const at = Math.max(want, free + 0.15), d = dur(join(dir, f));
  if (at - want > 0.3) console.log(`${f}: starts ${(at - want).toFixed(1)} s late, because the clip before it is long.`);
  const next = starts[n] ?? F.length;
  if (at + d > next + 0.5) console.log(`${f}: ${d.toFixed(1)} s long, runs ${(at + d - next).toFixed(1)} s into the next line. Shorten it or speed it up.`);
  free = at + d; placed.push({ f: join(dir, f), at });
}
if (free > F.length) console.log(`The voice ends at ${free.toFixed(1)} s, after the film (${F.length} s). The end will be cut.`);

const args = ['-y', '-loglevel', 'error', '-i', film];
placed.forEach((p) => args.push('-i', p.f));
const chains = placed.map((p, i) => `[${i + 1}:a]aresample=48000,adelay=${Math.round(p.at * 1000)}:all=1[a${i}]`);
const mix = `${placed.map((_, i) => `[a${i}]`).join('')}amix=inputs=${placed.length}:normalize=0,apad[voice]`;
args.push('-filter_complex', [...chains, mix].join(';'), '-map', '0:v', '-map', '[voice]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', out);
execFileSync('ffmpeg', args);
console.log(`wrote ${out} with ${placed.length} of ${starts.length} lines`);

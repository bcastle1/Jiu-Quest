// From repo root, node tools/render_shaved_dojo.mjs OUTPUT [slug ...]
// Produce lossless RGB sources for the films recorded in the indoor dojo.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { pairedStudies } from '../src/data/rotoEdge.js';
import { dojoSlugs, withFilmStage } from './film_registration.mjs';
import { prepareOutputDirectory } from './output_storage.mjs';

assert.ok(process.argv[2], 'Supply a private capture folder');
const output = resolve(process.argv[2]);
const selected = process.argv.slice(3);
const cast = [
  'original.shaved.none.lion.08090d.0.d99b71.17151a.f8fbff.f8fbff.d99b71',
  'tuya.shaved.none.phoenix.8b3ffc.0.b47a52.3b251b.112a58.112a58.b47a52',
];
// A resumed capture can point to an existing shared folder. Only mark a new destination.
if (await mkdir(output, { recursive:true })) prepareOutputDirectory(output);

async function film(page, name, take) {
  const { width, height, frames, fps } = take;
  assert.deepEqual([width, height, fps], [1280, 720, 24]);
  const file = join(output, name + '.partial.mkv');
  const finalFile = join(output, name + '.mkv');
  assert.ok(!existsSync(finalFile), 'Capture exists: ' + finalFile);
  const encoder = spawn('ffmpeg', ['-nostdin', '-loglevel', 'error', '-n', '-f', 'image2pipe', '-vcodec', 'png',
    '-framerate', '24', '-i', 'pipe:0', '-an', '-c:v', 'libx264rgb',
    '-threads', '4', '-pix_fmt', 'bgr0', '-preset', 'ultrafast', '-crf', '0', file],
    { windowsHide:true, stdio:['pipe','ignore','inherit'] });
  const closed = once(encoder, 'close');
  // Batch lossless PNG frames to bound memory and browser transport overhead.
  try {
    for (let start = 0; start < frames; start += 5) {
      const shots = await page.evaluate(({start, width, height, frames, fps}) => {
        const canvas = document.querySelector('canvas');
        const gl = canvas.getContext('webgl2');
        const batch = [];
        for (let i = start; i < Math.min(start + 5, frames); i++) {
          window.clock.currentTime = i / fps;
          window.clock.dispatchEvent(new Event('seeked'));
          if (+canvas.dataset.frame !== i || canvas.width !== width || canvas.height !== height) throw Error('Bad frame '+i);
          batch.push(canvas.toDataURL('image/png').split(',')[1]);
          if (gl.getError() || gl.isContextLost()) throw Error('Readback failed '+i);
        }
        return batch;
      }, {start, width, height, frames, fps});
      for (const png of shots) {
        if (!encoder.stdin.write(Buffer.from(png, 'base64'))) await once(encoder.stdin, 'drain');
      }
    }
  } finally {
    encoder.stdin.end();
  }
  assert.equal((await closed)[0], 0);
  const [info] = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,r_frame_rate,nb_read_frames', '-of', 'json', file], {windowsHide:true})).streams;
  assert.deepEqual([info.width, info.height, info.r_frame_rate, +info.nb_read_frames], [width, height, '24/1', frames]);
  await rename(file, finalFile);
  console.log(new Date().toISOString(), name, frames);
}

const browser = await chromium.launch({ channel:'chromium', args:['--enable-gpu','--disable-background-networking','--mute-audio'] });
try {
  for (const { slug, takes } of pairedStudies) {
    if (!dojoSlugs.has(slug) || selected.length && !selected.includes(slug)) continue;
    for (const take of takes) {
      const name = slug + '-' + take.performerSide;
      await withFilmStage(browser, slug, take, cast, null, page => film(page, name, take));
    }
  }
} finally { await browser.close(); }

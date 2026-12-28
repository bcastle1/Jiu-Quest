// Run after building ArmbarWebEditor. Use a fresh private output directory:
// node unreal/ArmbarWeb/Tools/render_shaved_films.mjs OUTPUT [BUILT_PROJECT]
// The compressed source movies are intermediates for the fallback compositor.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, cpSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import assets from '../../../src/unreal/studyAssets.json' with { type: 'json' };
import { pairedStudies } from '../../../src/data/rotoEdge.js';
import { shave } from './repack_wardrobe.mjs';

assert.ok(process.argv[2], 'Supply a new private capture folder');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = resolve(process.argv[2]);
const source = resolve(process.argv[3] || join(root, 'unreal/ArmbarWeb'));
const engine = process.env.UE_ROOT || join(homedir(), 'Epic Games/UE_5.9');
const editor = join(engine, 'Engine/Binaries/Win64/UnrealEditor-Cmd.exe');
const project = join(output, 'ArmbarWeb');
const content = join(project, 'Content/Playback');
const raw = join(project, 'Local/Films');
const videos = join(output, 'videos');
mkdirSync(output);
mkdirSync(videos);
mkdirSync(raw, { recursive: true });
mkdirSync(join(content, 'Wardrobe'), { recursive: true });
for (const name of ['Binaries/Win64', 'Source', 'Config', 'ArmbarWeb.uproject']) {
  cpSync(join(source, name), join(project, name), { recursive: true, filter: file => !file.endsWith('.pdb') });
}
for (const [id, file] of Object.entries(assets)) {
  assert.match(id, /^[a-z0-9-]+$/);
  const data = gunzipSync(readFileSync(join(root, 'public/assets/study-cast', file)));
  if (id.startsWith('take-')) writeFileSync(join(content, id.slice(5) + '.take'), data);
  else {
    if (id === 'face-original' || id === 'face-tuya') shave(data);
    writeFileSync(join(content, 'Wardrobe', id + '.part'), data);
  }
}
const queue = pairedStudies.flatMap(({ slug, takes }) => takes.map(take => {
  const { width, height, frames, fps, performerSide } = take;
  assert.deepEqual([width, height, fps], [1280, 720, 24]);
  return { name: slug + '-' + performerSide, frames };
})).sort((a, b) => a.name.localeCompare(b.name));

function run(command, args, log) {
  const child = spawn(command, args, { cwd: project, windowsHide: true,
    stdio: log ? ['ignore', log, log] : ['ignore', 'pipe', 'inherit'] });
  let stdout = '';
  child.stdout?.on('data', data => { stdout += data; });
  return new Promise((accept, reject) => {
    child.on('error', reject);
    child.on('close', code => code === 0 ? accept(stdout.trim()) : reject(new Error(command + ' exited ' + code)));
  });
}

async function encode({ name, frames }) {
  const src = join(raw, name + '.bgra');
  const temp = join(videos, name + '.partial.mkv');
  const expected = frames * 1280 * 720 * 4;
  for (;;) {
    if (failure) throw failure;
    if (statSync(src, { throwIfNoEntry: false })?.size === expected) {
      try {
        closeSync(openSync(src, 'r'));
        break;
      } catch (error) {
        if (!['EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      }
    }
    if (done) throw Error('Missing capture ' + name);
    await sleep(250);
  }
  await run('ffmpeg', ['-nostdin', '-loglevel', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'bgra',
    '-video_size', '1280x720', '-framerate', '24', '-i', src, '-an', '-frames:v', String(frames),
    '-c:v', 'libx264rgb', '-threads', '4', '-pix_fmt', 'bgr0', '-preset', 'ultrafast', '-crf', '0', temp]);
  const info = JSON.parse(await run('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,r_frame_rate,nb_read_frames', '-of', 'json', temp])).streams[0];
  assert.deepEqual([info.width, info.height, info.r_frame_rate, +info.nb_read_frames], [1280, 720, '24/1', frames]);
  renameSync(temp, join(videos, name + '.mkv'));
  unlinkSync(src);
  console.log(new Date().toISOString(), name, frames);
}

let failure, done = false;
const log = openSync(join(output, 'capture.log'), 'wx');
const capture = run(editor, [join(project, 'ArmbarWeb.uproject'), '-game', '-JQCapture', '-Multiprocess',
  '-JQTake=' + pairedStudies[0].slug,
  '-JQPlayer=original.shaved.none.lion.08090d.0.d99b71.17151a.f8fbff.f8fbff.d99b71',
  '-JQRival=tuya.shaved.none.phoenix.8b3ffc.0.b47a52.3b251b.112a58.112a58.b47a52',
  '-RenderOffscreen', '-unattended', '-NoSplash', '-NoSound', '-NoScreenMessages', '-NoVsync', '-windowed',
  '-ResX=1280', '-ResY=720', '-ForceRes', '-NoLiveCoding', '-NoLoadingScreen', '-stdout', '-FullStdOutLogOutput',
  '-abslog=' + join(output, 'Studio.log'), '-ExecCmds=DisableAllScreenMessages,r.ScreenPercentage 100,r.AntiAliasingMethod 1'],
  log).catch(error => { failure = error; }).finally(() => { done = true; closeSync(log); });
for (const film of queue) await encode(film);
await capture;
if (failure) throw failure;
console.log('Verified', queue.length, 'shaved films in', videos);

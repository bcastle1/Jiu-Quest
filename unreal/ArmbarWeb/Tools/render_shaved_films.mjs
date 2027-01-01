// Run after building ArmbarWebEditor. Use a fresh private output directory:
// node unreal/ArmbarWeb/Tools/render_shaved_films.mjs OUTPUT [BUILT_PROJECT]
// The compressed source movies are intermediates for the fallback compositor.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, cpSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import assets from '../../../src/unreal/studyAssets.json' with { type: 'json' };
import { pairedStudies } from '../../../src/data/rotoEdge.js';
import { prepareOutputDirectory, storagePython } from '../../../tools/output_storage.mjs';
import { shave } from './repack_wardrobe.mjs';
import { createShavedFrames, encodeShavedFilm } from './shaved_capture.mjs';

assert.ok(process.argv[2], 'Supply a new private capture folder');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = resolve(process.argv[2]);
const source = resolve(process.argv[3] || join(root, 'unreal/ArmbarWeb'));
const engine = process.env.UE_ROOT || join(homedir(), 'Epic Games/UE_5.9');
const editor = join(engine, 'Engine/Binaries/Win64/UnrealEditor-Cmd.exe');
const project = join(output, 'ArmbarWeb');
const content = join(project, 'Content/Playback');
const videos = join(output, 'videos');

// Keep the ownership snapshot in one child for this run. No journal can be
// replayed against a past job, and a failed render never sends "success".
async function watchCopies() {
  const python = storagePython();
  if (!python) return;
  const script = fileURLToPath(new URL('./render_copies.py', import.meta.url));
  const child = spawn(python, ['-I', '-B', script], { cwd: output, windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'] });
  child.on('error', () => child.stdout.destroy());
  child.stdin.on('error', () => child.stdout.destroy());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  if ((await lines.next()).value !== 'ready') return;
  return async phase => {
    child.stdin.write(phase + '\n');
    const { value } = await lines.next();
    if (phase === 'success' && value) console.log(value);
  };
}

mkdirSync(output);
prepareOutputDirectory(output);
const copies = await watchCopies();
mkdirSync(videos);
const raw = createShavedFrames(project);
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
await copies?.('snapshot');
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
  await encodeShavedFilm(run, src, videos, frames);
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
await copies?.('success');
console.log('Verified', queue.length, 'shaved films in', videos);
console.log('Kept all raw captures in', raw);

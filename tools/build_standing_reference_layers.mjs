// Rebuild the neutral stance from a verified native fc_pair reference job.
// node tools/build_standing_reference_layers.mjs <job-dir> <sequence> <review-dir> [--install]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [capturePath, sequence, reviewPath, ...options] = process.argv.slice(2);
const settingsIndex = options.indexOf('--settings');
const settings = settingsIndex >= 0 ? options.splice(settingsIndex, 2)[1] : null;
assert.ok(settingsIndex < 0 || settings, 'Supply --settings with a wardrobe registration file');
const install = options.includes('--install');
assert.ok(capturePath && sequence?.startsWith('/Game/') && reviewPath && options.every(arg => arg === '--install'),
  'Supply the native job, its accepted sequence and a review directory');
const root = fileURLToPath(new URL('..', import.meta.url));
const capture = resolve(capturePath), review = resolve(reviewPath);
const load = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const report = await load(join(capture, 'report.json'));
const result = await load(join(capture, 'job-result.json'));
assert.ok(result.ok && result.job === 'fc_pair' && report.status === 'complete', 'Unfinished native standing job');
assert.equal(report.spec.sequence, sequence);
assert.equal(report.spec.camera, 'side');
assert.equal(report.spec.cameraFov, 45);
assert.deepEqual(report.spec.frames, [0]);
assert.deepEqual(report.spec.cameras.side, { position: [560, 24, 115], aim: [0, 24, 90] });
for (const [role, mesh] of [['Attacker', 'SK_standing_tail_gi_AthleticV1'], ['Defender', 'SK_standing_gi_AthleticV1']]) {
  assert.equal(report.outfits.find(item => item.role === role)?.shown,
    '/Game/AthleticFit_20261117/V1/' + mesh + '.' + mesh);
}

const pack = join(review, 'positions');
await mkdir(join(pack, 'standing'), { recursive: true });
const entries = [];
let sourceBones;
for (const pass of ['base', 'lead-gi-white', 'other-gi-white', 'lead-belt-white', 'other-belt-white']) {
  const stem = 'ref__' + pass;
  const shot = report.spec.passes.find(item => item.pass === stem);
  const output = report.outputs.find(item => item.stem === stem);
  const entry = result.outputs.find(item => item.file === stem + '.0000.png');
  const state = report.captures.find(item => item.stem === stem)?.state;
  assert.ok(output?.sameFrozenGeometry && entry && state && shot);
  assert.deepEqual([entry.camera, entry.frame, entry.set], ['side', 0, 'dojo_tatami']);
  const bones = ['Attacker', 'Defender'].map(role => {
    assert.equal(shot.heads[role].head, null);
    const { body, outfit } = state.roles[role].allBonesSha256;
    assert.match(body, /^[a-f0-9]{64}$/);
    assert.match(outfit, /^[a-f0-9]{64}$/);
    return [body, outfit];
  });
  sourceBones ??= bones;
  assert.deepEqual(bones, sourceBones, 'The actors or their clothing moved between passes');
  const image = await readFile(join(capture, entry.file));
  const sha256 = createHash('sha256').update(image).digest('hex');
  assert.equal(sha256, entry.sha256);
  assert.equal(sha256, output.sha256);
  assert.equal(image.length, entry.bytes);
  const file = 'standing/' + pass + '.png';
  await writeFile(join(pack, file), image);
  entries.push({ position: 'standing', pass, file, bytes: entry.bytes, sha256, width: 2560, height: 1440,
    camera: 'side', sourceClip: 'standing_stance/fighter-side.mp4', sourceFrame: 0, sourceSequence: sequence, poseReviewed: false });
}
await writeFile(join(pack, 'positions.json'), JSON.stringify(entries, null, 2));
const moduleFile = join(review, 'positionStills.data.mjs');
const layers = join(review, 'layers');
const build = spawnSync(process.execPath, [join(root, 'tools/build_unreal_position_layers.mjs'), pack,
  '--public', layers, '--module', moduleFile, '--debug', join(review, 'wardrobe'),
  ...(settings ? ['--settings', resolve(settings)] : [])], { encoding: 'utf8' });
assert.equal(build.status, 0, build.stderr);
await writeFile(join(review, 'wardrobe-report.json'), build.stdout);
const [still] = (await import(pathToFileURL(moduleFile))).default;
assert.equal(still.sourceSequence, sequence);
if (install) {
  for (const url of Object.values(still.layers)) {
    await copyFile(join(layers, 'standing', url.split('/').pop()), join(root, 'public', url));
  }
  await copyFile(moduleFile, join(root, 'src/unreal/positionStills.data.js'));
}
console.log(JSON.stringify({ sequence, stagedLayers: Object.keys(still.files).length, sources: still.sources }));

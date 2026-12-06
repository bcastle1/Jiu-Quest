// Build web images from completed Unreal front-camera renders of the JiuQuest athlete.
// Usage: node tools/build_unreal_preset_fronts.mjs <native-run-directory> [...]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { giLight, loadSharp, SCENES } from './build_unreal_athlete_heads.mjs';
import { PRESET_FACES } from '../src/unreal/athleteHeadOptions.js';
import { UNREAL_ATHLETE } from '../src/unreal/athlete.js';

const sharp = loadSharp();
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const presetDir = join(publicDir, 'assets/unreal-athlete/presets');
const front = SCENES.front;
const [width, height] = front.size;
const raw = { width, height, channels: 3 };
const sha256 = data => createHash('sha256').update(data).digest('hex');
const readJSON = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));

async function loadPass(folder, result, id, pass) {
  const entry = result.outputs.find(row => row.head === id && row.pass === pass);
  assert.ok(entry && entry.file === `${id}__${pass.slice(3)}.0000.png`, `Missing ${id} ${pass}`);
  const data = await readFile(join(folder, entry.file));
  assert.equal(sha256(data), entry.sha256);
  const meta = await sharp(data).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['png', ...front.render]);
  const [left, top, cropWidth, cropHeight] = front.crop;
  return sharp(data).removeAlpha().toColourspace('srgb')
    .extract({ left, top, width: cropWidth, height: cropHeight })
    .resize(width, height, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
}

function fittedJacket(white, black, productionJacket) {
  // Hair and the neckline cast shadows on the jacket. Recalculate the upper
  // part from the character's own aligned passes, blending above the fixed hem.
  const collarHeight = 630;
  const rowBytes = width * 3;
  const upper = data => ({ width, height: collarHeight, data: data.subarray(0, collarHeight * rowBytes) });
  const collar = giLight(upper(white), upper(black)).data;
  const jacket = Buffer.from(productionJacket);
  for (let y = 0; y < collarHeight; y++) {
    const weight = Math.min(1, (collarHeight - y) / 12);
    const end = (y + 1) * rowBytes;
    for (let i = y * rowBytes; i < end; i++) {
      jacket[i] = Math.round(jacket[i] + weight * (collar[i] - jacket[i]));
    }
  }
  return jacket;
}

function verifyGi(id, white, black, jacket, pants) {
  // Compare reconstructed white cloth against the native white pass.
  // The threshold selects garment pixels so the black studio cannot dilute an error.
  let error = 0;
  let channels = 0;
  for (let i = 0; i < black.length; i += 3) {
    const minimumIncrease = Math.min(white[i] - black[i], white[i + 1] - black[i + 1], white[i + 2] - black[i + 2]);
    if (minimumIncrease < 45) continue;
    for (let channel = i; channel < i + 3; channel++) {
      const rebuilt = Math.min(255, black[channel] + jacket[channel] + pants[channel]);
      error += Math.abs(white[channel] - rebuilt);
    }
    channels += 3;
  }
  const mean = error / channels;
  assert.ok(channels > width * height * 0.25 && mean < 12, `${id}: garment reconstruction failed (${mean})`);
  return { whiteGiMeanError: Number(mean.toFixed(2)), garmentSamples: channels / 3 };
}

async function saveWebp(destination, image, quality) {
  const temp = `${destination}.${process.pid}.tmp`;
  await writeFile(temp, await image.webp({ quality, effort: 6 }).toBuffer());
  await rename(temp, destination);
}

async function build(folder, productionJacket, pants) {
  const [result, report] = await Promise.all(['job-result.json', 'report.json'].map(name => readJSON(join(folder, name))));
  assert.ok(result.ok && report.status === 'complete', 'Unreal render did not complete');
  assert.deepEqual(report.camera.position, [0, 325, 88]);
  assert.equal(report.camera.fov, 30);
  assert.ok(report.productionOutfit?.includes('SK_front_gi_AthleticV1'), 'Unexpected outfit');
  for (const id of new Set(result.outputs.map(row => row.head))) {
    const face = PRESET_FACES.find(row => row.id === id);
    assert.ok(face, `Unexpected preset ${id}`);
    const donor = report.donors[id];
    assert.equal(donor.nativePreset, `/MetaHumanCharacter/Optional/Presets/${face.label}`);
    assert.ok(donor.grooms?.Hair?.groom && donor.grooms.Hair.binding, `Missing the preset hairstyle for ${id}`);
    const shots = report.shots.filter(shot => shot.head === id);
    assert.ok(shots.length >= 2 && shots.every(shot => Number.isFinite(shot.headGapCm) && shot.headGapCm < 0.1),
      `Face and body joints do not line up for ${id}`);

    const [black, white] = await Promise.all(['gi-black', 'gi-white'].map(pass => loadPass(folder, result, id, pass)));
    const jacket = fittedJacket(white, black, productionJacket);
    const verification = verifyGi(id, white, black, jacket, pants);
    const [left, top, thumbWidth, thumbHeight] = front.thumbBox;
    const portrait = sharp(white, { raw }).extract({ left, top, width: thumbWidth, height: thumbHeight });
    await mkdir(join(presetDir, id), { recursive: true });
    await Promise.all([
      saveWebp(join(presetDir, id, 'base.webp'), sharp(black, { raw }), 92),
      saveWebp(join(presetDir, id, 'jacket.webp'), sharp(jacket, { raw }), 92),
      saveWebp(join(presetDir, id + '.webp'), portrait, 94),
    ]);
    console.log(JSON.stringify({ id, ...verification }));
  }
}

const folders = process.argv.slice(2);
assert.ok(folders.length, 'Supply completed native front render directories');
const loadLayer = name => sharp(join(publicDir, UNREAL_ATHLETE.layers[name])).removeAlpha().raw().toBuffer();
const [jacket, pants] = await Promise.all(['jacket', 'pants'].map(loadLayer));
for (const folder of folders) await build(resolve(folder), jacket, pants);

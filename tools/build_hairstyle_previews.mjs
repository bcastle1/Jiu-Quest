// Rebuild the four selectable colors and each face's hairstyle thumbnails.
// Inputs are the registered native front renders, groom cutouts and scalp fits.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadSharp } from './build_unreal_athlete_heads.mjs';
import { FACE_THUMB_CROP } from './fit_dean_front_collar.mjs';
import { ATHLETE_FACES, ATHLETE_HAIRS, ATHLETE_HAIR_COLORS, hasRenderedHair } from '../src/unreal/athleteHeadOptions.js';
import { ATHLETE_HEADS, athleteHairThumb, athleteHeadPicture, fittedHairBox, hairColorUrl } from '../src/unreal/athleteHeads.js';
import hairFit from '../src/unreal/athleteHairFit.json' with { type: 'json' };

const sharp = loadSharp();
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const disk = (url) => join(publicDir, url);
const folder = '/assets/unreal-athlete/hairstyles';
const { values } = parseArgs({ options: {
  face: { type: 'string', multiple: true }, hair: { type: 'string', multiple: true }, 'thumbnails-only': { type: 'boolean' },
} });
function selected(options, ids = options.map(option => option.id)) {
  return ids.map(id => {
    const option = options.find(item => item.id === id);
    assert.ok(option, `Unknown option: ${id}`);
    return option;
  });
}
const faces = selected(ATHLETE_FACES, values.face);
const hairs = selected(ATHLETE_HAIRS, values.hair);
// Representative shadow, midtone and highlight for each color. Transfer the
// donor's strand luminance into this range, preserving its alpha and texture.
const tones = {
  black: [[7, 6, 7], [29, 25, 24], [75, 68, 65]],
  brown: [[15, 8, 5], [65, 40, 27], [126, 89, 64]],
  blond: [[48, 34, 22], [152, 124, 82], [228, 205, 154]],
  grey: [[34, 33, 34], [114, 112, 111], [200, 199, 196]],
};

async function tintGroom(id, face) {
  const stem = face ? `fitted/${face}/${id}` : id;
  const { data, info } = await sharp(disk(`${folder}/${stem}.webp`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const luminance = (i) => Math.round(data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722);
  const samples = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 160) samples.push(luminance(i));
  }
  assert.ok(samples.length > 50, `Empty groom: ${id}`);
  samples.sort((a, b) => a - b);
  const knots = [0.03, 0.5, 0.97].map(q => samples[Math.floor((samples.length - 1) * q)]);
  for (const { id: color } of ATHLETE_HAIR_COLORS) {
    const ramp = tones[color], tinted = Buffer.from(data);
    for (let i = 0; i < data.length; i += 4) {
      const value = luminance(i), lo = value <= knots[1] ? 0 : 1;
      const t = (value - knots[lo]) / Math.max(1, knots[lo + 1] - knots[lo]);
      for (let c = 0; c < 3; c++) {
        tinted[i + c] = Math.max(0, Math.min(255, Math.round(ramp[lo][c] + t * (ramp[lo + 1][c] - ramp[lo][c]))));
      }
    }
    const destination = disk(hairColorUrl(face, id, color));
    await mkdir(dirname(destination), { recursive: true });
    await sharp(tinted, { raw: info }).webp({ quality: 92, alphaQuality: 100 }).toFile(destination);
  }
}

async function thumbnails(face) {
  const bald = athleteHeadPicture({ athleteFace: face.id, athleteHair: 'shaved', athleteHairStyled: true });
  const patches = [];
  if (bald.head) {
    const [left, top] = ATHLETE_HEADS.athlete.headBox;
    patches.push({ input: disk(bald.head.url), left, top });
  }
  const base = await sharp(disk(bald.base)).composite(patches).png().toBuffer();
  const front = await sharp(base).composite([{ input: disk(bald.jacket), blend: 'add' }]).png().toBuffer();
  const authored = face.front && await sharp(disk(face.front.base))
    .composite([{ input: disk(face.front.jacket), blend: 'add' }]).png().toBuffer();
  for (const { id } of hairs) {
    if (!face.portrait && hasRenderedHair(id)) continue;
    const layers = [];
    if (id !== 'shaved' && id !== face.nativeHair) {
      const [left, top, width, height] = fittedHairBox(face.id, id).map(Math.round);
      const input = await sharp(disk(hairColorUrl(face.id, id, 'groom'))).resize(width, height, { fit: 'fill' }).png().toBuffer();
      layers.push({ input, left, top });
    }
    const composed = id === face.nativeHair ? authored : await sharp(front).composite(layers).png().toBuffer();
    const destination = disk(athleteHairThumb(face.id, id));
    await mkdir(dirname(destination), { recursive: true });
    await sharp(composed).extract(FACE_THUMB_CROP).resize(144, 144)
      .webp({ quality: 90 }).toFile(destination);
  }
}

await mkdir(disk(`${folder}/colors`), { recursive: true });
for (const { id } of (values['thumbnails-only'] ? [] : hairs)) {
  if (id === 'shaved') continue;
  if (hairFit.styles.includes(id)) {
    for (const face of faces) {
      if (face.portrait || !hasRenderedHair(id)) await tintGroom(id, face.id);
    }
  } else {
    await tintGroom(id);
  }
}
for (const face of faces) await thumbnails(face);

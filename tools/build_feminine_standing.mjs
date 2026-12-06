// Run with node tools/build_feminine_standing.mjs. Fit all registered wardrobe
// passes together in the fixed standing camera without resampling the other
// athlete, the mat, or the head that the hairstyle sprites are registered to.
import assert from 'node:assert/strict';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import faces from '../src/unreal/feminineBodyFaces.json' with { type: 'json' };
import { loadSharp } from './build_unreal_athlete_heads.mjs';

const sharp = loadSharp();
const standing = fileURLToPath(new URL('../public/assets/unreal-positions/standing/', import.meta.url));
const width = 1620, height = 1080;
const scale = width / 1080; // Landmarks from the 1080 × 720 standing reference.

// Each point describes a destination center, the horizontal/vertical reach
// of its influence, and the distance the fabric has moved from its source.
// The two poses have different shoulder angles, belt lines and stances.
const poses = {
  lead: {
    area: [138, 149, 410, 455],
    points: [
      [310, 176, 61, 43, 4, 12],   // shoulder cap
      [281, 215, 46, 62, 6, 4],    // back and upper sleeve
      [368, 240, 48, 42, 12, 5],   // forward chest, under the lapel
      [377, 254, 38, 26, 6, 1],
      [246, 263, 67, 65, 9, -2],   // taper into the belt
      [224, 298, 67, 58, 13, -2],
      [300, 349, 42, 27, -7, -4],
      [165, 354, 65, 48, -9, 1],   // upper hip and jacket skirt
      [205, 390, 65, 54, -7, 2],
    ],
    light: [[369, 236, 22, 22, .055], [354, 263, 27, 15, -.09]],
  },
  other: {
    area: [649, 132, 933, 457],
    points: [
      [752, 165, 55, 42, -4, 11],
      [795, 212, 40, 60, -6, 3],
      [676, 222, 46, 44, -12, 5],
      [674, 244, 35, 29, -6, 2],
      [811, 246, 62, 64, -8, -2],
      [837, 281, 64, 55, -12, -1],
      [746, 339, 42, 25, 7, -4],
      [890, 340, 64, 49, 9, 2],
      [855, 380, 61, 57, 6, 2],
    ],
    light: [[680, 222, 23, 23, .055], [686, 252, 25, 16, -.09]],
  },
};

// A smooth falloff with zero slope at the landmark and its outer boundary.
function influence(x, y, [cx, cy, rx, ry]) {
  const r2 = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
  return r2 < 1 ? (1 - r2) ** 2 : 0;
}

function makeLookup(pose) {
  const [left, top, right, bottom] = pose.area.map(v => Math.round(v * scale));
  const pixels = [];
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const u = x / scale, v = y / scale;
      let dx = 0, dy = 0, gain = 1;
      for (const point of pose.points) {
        const weight = influence(u, v, point);
        dx += weight * point[4];
        dy += weight * point[5];
      }
      // Broad light/dark transitions follow the wrap of the lapel. Keeping
      // the shading on the fabric layer preserves every preset's skin tone.
      for (const light of pose.light) gain += influence(u, v, light) * light[4];
      if (!dx && !dy && gain === 1) continue;
      const sx = x - dx * scale, sy = y - dy * scale;
      const ix = Math.floor(sx), iy = Math.floor(sy);
      pixels.push({
        dst: (y * width + x) * 3, src: (iy * width + ix) * 3,
        fx: sx - ix, fy: sy - iy, gain,
      });
    }
  }
  return pixels;
}

async function fit(file, lookup, jacket = false) {
  const { data, info } = await sharp(join(standing, file)).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [width, height, 3], file);
  const result = Buffer.from(data);
  for (const { dst, src, fx, fy, gain } of lookup) {
    const below = src + width * 3;
    for (let c = 0; c < 3; c++) {
      const a = (1 - fx) * data[src + c] + fx * data[src + 3 + c];
      const b = (1 - fx) * data[below + c] + fx * data[below + 3 + c];
      result[dst + c] = Math.min(255, Math.round(((1 - fy) * a + fy * b) * (jacket ? gain : 1)));
    }
  }
  const out = join(standing, 'feminine', file);
  await mkdir(dirname(out), { recursive: true });
  // The rest of the decoded source, including the opposite fighter, stays
  // pixel-identical. Repeated lossy JPEG/WebP encoding would change it.
  const encoded = await sharp(result, { raw: { width, height, channels: 3 } }).webp({ lossless: true, effort: 4 }).toBuffer();
  const temporary = out + '.' + process.pid + '.tmp';
  await writeFile(temporary, encoded);
  await rename(temporary, out);
}

for (const [role, pose] of Object.entries(poses)) {
  const lookup = makeLookup(pose);
  await fit(role + '-pants.webp', lookup);
  await fit(role + '-belt.webp', lookup);
  for (const face of faces) {
    for (const source of ['presets', 'hair-bases']) {
      const prefix = join(source, face, role);
      await fit(prefix + '-base.webp', lookup);
      await fit(prefix + '-jacket.webp', lookup, true);
    }
  }
}

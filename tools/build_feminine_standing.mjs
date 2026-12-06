// Run with node tools/build_feminine_standing.mjs. Fit all registered wardrobe
// passes together in the fixed standing camera without resampling the other
// athlete, the mat, or the head that the hairstyle sprites are registered to.
import assert from 'node:assert/strict';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import faces from '../src/unreal/feminineBodyFaces.json' with { type: 'json' };
import poses from './feminine_standing_landmarks.json' with { type: 'json' };
import { loadSharp } from './build_unreal_athlete_heads.mjs';

const sharp = loadSharp();
const standing = fileURLToPath(new URL('../public/assets/unreal-positions/standing/', import.meta.url));
const width = 1620, height = 1080;
const scale = width / 1080; // Landmarks from the 1080 × 720 standing reference.


// Each landmark defines its center, reach and displacement on the 1080px
// reference. The same camera measurements fit the revised posture plates.
// The falloff has zero slope at the landmark and its outer boundary.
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

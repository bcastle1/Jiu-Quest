// Generate the fitted Profile jacket from the registered Unreal depth passes.
// node tools/build_profile_jacket_fit.mjs <directory containing cameron-fit2 and cameron-height2>
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSharp } from './build_unreal_athlete_heads.mjs';
import crops from '../src/unreal/profileCrops.json' with { type: 'json' };
import { columns, grid, jacketTile, lightScale, offsetScale, pitches, stride } from '../src/unreal/profileJacket.js';

const sharp = loadSharp();
const root = process.argv[2];
assert.ok(root, 'Specify the original Unreal depth capture directory');
const lens = 2985.640646;
const sq = a => a * a;
const ease = (x, lo, hi) => {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t * t * (3 - 2*t);
};
const bell = (x, center, radius) => Math.exp(-sq((x - center) / radius));

// Use the same lapel, waist, and light landmarks as build_feminine_front.py.
// X runs across the shoulders, Y points forward and Z is height in cm.
// Evaluate them on the garment surface, never on the occluding arm or back.
function jacket(X, Y, Z) {
  const x = 425.65 + X * lens / (325 - Y) * 1760 / 1845;
  const y = 851.36 - (Z - 88) * lens / (325 - Y) * 1760 / 1845;
  const area = (cx, cy, rx, ry) => bell(x, cx, rx) * bell(y, cy, ry);
  const side = Math.abs(X - 2);
  const torso = ease(side, 26, 18);
  const front = ease(Y - .25 * X, 1, 9) * torso * ease(Z, 105, 117) * ease(Z, 150, 144);
  const left = area(364, 464, 64, 68), right = area(504, 446, 78, 75);
  const waist = bell(Z, 110, 12);
  const shoulder = bell(Z, 140, 10) * ease(side, 8, 22);
  const upper = ease(Z, 92, 104) * ease(Z, 154, 145);
  const dx = -upper * ((.95 + waist) * torso + (X - 2) * (.189 * waist * torso + .04 * shoulder)
    + 2.55 * ease(X, -14, -24) * bell(Z, 132, 17))
    + front * (right - left) * .87;
  const dy = front * (3.8 * bell(Z, 131, 9) * (.46 + .54 * bell(side, 8, 8)))
    - upper * (Y + 1) * .09 * waist * torso;
  const dz = front * (1.65 * left + 2 * right) - upper * (1.15 + .95 * ease(X, 5, 19)) * shoulder;

  const l = x - 352, r = x - 507;
  const lapel = bell(x, 432 - .31 * (y - 330), 18);
  const light = front * (
    .145 * area(355, 428, 63, 61) + .15 * area(499, 428, 72, 63)
    - .168 * area(352, 496 - .18*l - .0029*l*l, 54, 43) * (1 - .62 * lapel)
    - .205 * area(510, 516 - .13*r - .0031*r*r, 64, 50)
    - .059 * area(432, 453, 32, 73))
    - .07 * waist * torso * ease(side, 6, 14) * ease(Y, -3, 7);
  return { dx, dy, dz, light };
}

// Smooth the forward offsets across the silhouette before inverting them.
// Normalize by coverage to extend the outer seam into the adjacent air.
function smooth(values, passes) {
  let temp = new Float32Array(values.length);
  for (let n = 0; n < passes; n++) {
    for (const step of [1, grid]) {
      for (let i = grid * 2; i < values.length - grid * 2; i++) {
        if (step === 1 && (i % grid < 2 || i % grid >= grid - 2)) continue;
        temp[i] = (values[i-2*step] + values[i-step] + values[i] + values[i+step] + values[i+2*step]) / 5;
      }
      [values, temp] = [temp, values];
    }
  }
  return values;
}

async function camera(pitch, angle) {
  const { left, top, width, height, outWidth, outHeight } = crops[pitch];
  const scale = outHeight / height;
  const id = pitches.indexOf(pitch) * 1000 + angle;
  const dir = pitch ? 'cameron-height2' : 'cameron-fit2';
  const file = 'view-' + String(id).padStart(3, '0') + '.png';
  const { data, info } = await sharp(join(root, dir, 'depth', file)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [1600, 2000, 3]);
  const a = angle * Math.PI / 180, b = pitch * Math.PI / 180;
  const c = Math.cos(a), s = Math.sin(a), cp = Math.cos(b), sp = Math.sin(b);
  const D = pitch ? 340 : 325;
  const center = (800 - left) * outWidth / width;
  const margin = (grid * stride - outWidth) / 2;
  const count = grid * grid;
  const [mx, my, gain, weight] = Array.from({ length: 4 }, () => new Float32Array(count));

  // Unproject the depth buffer, fit the two panels in world space, then
  // project into this camera again. The back of the jacket stays unlit.
  for (let j = 15; j < grid; j++) for (let i = 5; i < grid - 5; i++) {
    const k = j * grid + i;
    const x = Math.floor(left + (i * stride - margin + .5) * width / outWidth);
    const y = Math.floor(top + (j * stride + .5) / scale);
    const p = 3 * (y * 1600 + x);
    const depth = 10 / (1 - data[p]/255 - data[p+1]/65025 - data[p+2]/16581375);
    if (depth < 250 || depth > 415) continue;
    const u = x + .5 - 800, v = 999.5 - y;
    const lateral = u * depth / lens, vertical = v * depth / lens;
    const radial = (D - depth) * cp - vertical * sp;
    const X = radial * s + lateral * c, Y = radial * c - lateral * s;
    const Z = 88 + (D - depth) * sp + vertical * cp;
    const { dx, dy, dz, light } = jacket(X, Y, Z);
    const forward = dx * s + dy * c;
    const next = depth - forward * cp - dz * sp;
    mx[k] = ((lateral + dx * c - dy * s) * lens / next - u) * scale;
    my[k] = (v - (vertical + dz * cp - forward * sp) * lens / next) * scale;
    gain[k] = light;
    weight[k] = 1;
  }

  const coverage = smooth(weight.slice(), 4);
  smooth(mx, 4);
  smooth(my, 4);
  const mask = smooth(weight, 1);
  smooth(gain, 1);
  for (let j = 0; j < grid; j++) for (let i = 0; i < grid; i++) {
    const k = j * grid + i;
    const y = stride * j, x = stride * i - margin;
    // Keep the original Profile fit through the belt and upper thigh.
    const row = (top + y / scale - 107) * 1760 / 1845;
    const taper = (.095 * bell(row, 420, 124) + .09 * bell(row, 704, 164)
      + .068 * bell(row, 867, 100)) * (.65 + .35 * c*c);
    const fade = ease(y, 128, 184) * ease(y, 1016, 930);
    const norm = Math.max(.085, coverage[k]);
    mx[k] = fade * (mx[k] / norm - taper * (x - center));
    my[k] *= fade / norm;
    gain[k] *= fade / Math.max(.15, mask[k]);
  }

  function sample(channel, x, y) {
    const u = Math.max(0, Math.min(grid - 1.001, x / stride));
    const v = Math.max(0, Math.min(grid - 1.001, y / stride));
    const p = Math.floor(v) * grid + Math.floor(u), q = p + grid;
    const fx = u % 1, fy = v % 1;
    return (channel[p] * (1-fx) + channel[p+1] * fx) * (1-fy)
      + (channel[q] * (1-fx) + channel[q+1] * fx) * fy;
  }
  const tile = jacketTile(pitch, angle);
  for (let j = 0; j < grid; j++) for (let i = 0; i < grid; i++) {
    const x = i * stride, y = j * stride;
    let u = x, v = y;
    for (let step = 0; step < 10; step++) {
      const dx = x - sample(mx, u, v) - u, dy = y - sample(my, u, v) - v;
      u += .75 * dx;
      v += .75 * dy;
      if (Math.abs(dx) + Math.abs(dy) < .02) break;
    }
    const k = 3 * ((tile.y + j) * atlasWidth + tile.x + i);
    atlas[k] = 128 + offsetScale * (u - x);
    atlas[k+1] = 128 + offsetScale * (v - y);
    atlas[k+2] = 128 + lightScale * sample(gain, u, v);
  }
}

const atlasWidth = grid * columns, atlasHeight = grid * ((72 + 24 * (pitches.length - 1)) / columns);
const atlas = new Uint8ClampedArray(atlasWidth * atlasHeight * 3);
for (const pitch of pitches) {
  for (let angle = 0; angle < 360; angle += pitch ? 15 : 5) await camera(pitch, angle);
}
const output = fileURLToPath(new URL('../src/unreal/profileJacketFit.webp', import.meta.url));
const info = await sharp(Buffer.from(atlas.buffer), { raw: { width: atlasWidth, height: atlasHeight, channels: 3 } })
  .webp({ lossless: true, effort: 4 }).toFile(output);
console.log('Fitted 168 Profile cameras in', info.size, 'bytes.');

// Check the actual camera pixels after WebP decoding and Profile shading.
// A missing groom can still leave a valid image with the right dimensions.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadSharp } from './build_unreal_athlete_heads.mjs';
import { shadeProfileHair } from '../src/unreal/profileHair.js';
import { sheetFor } from '../src/unreal/profileTake.js';
import tones from '../src/unreal/profileGroomTones.json' with { type: 'json' };
import ramps from '../src/unreal/profileHairTones.json' with { type: 'json' };

const sharp = loadSharp();
const luma = (r, g, b) => Math.round(.2126 * r + .7152 * g + .0722 * b);
const reference = ramps.grey.map(rgb => luma(...rgb));

function measure(data, width, column, row) {
  const bins = new Uint32Array(256);
  for (let y = row * 448; y < (row + 1) * 448; y++) {
    for (let x = column * 416; x < (column + 1) * 416; x++) {
      const i = 4 * (y * width + x);
      if (data[i + 3] > 160) bins[luma(data[i], data[i + 1], data[i + 2])]++;
    }
  }
  for (let i = 1; i < bins.length; i++) bins[i] += bins[i - 1];
  assert.ok(bins[255] > 50, 'Missing opaque strands');
  return [.03, .5, .97].map(q => bins.findIndex(n => n > q * (bins[255] - 1)));
}

// A solid slice of scalp or a missing braid can pass the tone checks.
// Inspect the alpha that actually reaches the zoomed portrait.
function checkCoverage(data, width, column, row, style, pitch, angle) {
  const label = `${style} at ${pitch}°, ${angle}°`;
  let visible = 0, partial = 0, separated = 0;
  for (let y = 0; y < 448; y++) {
    let last = -1, gaps = 0;
    const start = ((row * 448 + y) * width + column * 416) * 4;
    for (let x = 0; x < 416; x++) {
      const alpha = data[start + x * 4 + 3];
      if (alpha > 32) {
        visible++;
        if (alpha < 224) partial++;
      }
      if (alpha > 160) {
        if (last >= 0 && x - last > 5) gaps++;
        last = x;
      }
    }
    if (gaps >= 7) separated++;
  }
  if (style === 'brush-cut') {
    assert.ok(partial > .4 * visible && partial < .9 * visible, label + ' lost the taper');
  } else {
    assert.ok(separated >= 30, label + ' merged the hanging braids');
  }
}

let views = 0;
for (const [style, { knots }] of Object.entries(tones)) {
  for (const pitch of [0, -8, 10, 20, 30]) {
    let previous, pixels, width;
    const error = [0, 0, 0];
    const step = pitch ? 15 : 5;
    for (let angle = 0; angle < 360; angle += step) {
      const { name, column, row } = sheetFor(pitch, angle);
      if (name !== previous) {
        const path = new URL(`../public/assets/profile-orbit/styles/${style}/${name}.webp`, import.meta.url);
        const { data, info } = await sharp(fileURLToPath(path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        width = info.width;
        pixels = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
        // Grey makes both crushed shadows and white clipping easy to measure.
        shadeProfileHair(pixels, knots, 'grey');
        previous = name;
      }
      if ((style === 'brush-cut' && [90, 270, 285].includes(angle)) ||
          (style === 'twisted-braids' && !pitch && angle === 225)) {
        checkCoverage(pixels, width, column, row, style, pitch, angle);
      }
      const values = measure(pixels, width, column, row);
      for (let i = 0; i < values.length; i++) error[i] += Math.abs(values[i] - reference[i]);
      assert.ok(Math.abs(values[1] - reference[1]) < 25, `${style} at ${pitch}°, ${angle}° has median ${values[1]}`);
      views++;
    }
    const drift = error.map(total => total * step / 360);
    assert.ok(Math.max(...drift) < 8, `${style} at ${pitch}° has excess tonal drift ${drift}`);
  }
}
console.log(`Verified portrait lighting in ${views} interchangeable hair views.`);

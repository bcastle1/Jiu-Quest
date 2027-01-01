// Compare bright strand position and peak intensity against the actual
// Profile sprites. Run with --all-colors to include every dye and natural hair.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadSharp } from './build_unreal_athlete_heads.mjs';
import { hairColorUrl } from '../src/unreal/athleteHeads.js';
import { shadeProfileHair } from '../src/unreal/profileHair.js';
import { measurePortraitShine, matchPortraitShine } from '../src/unreal/profileHighlights.js';
import { sheetFor } from '../src/unreal/profileTake.js';
import tones from '../src/unreal/profileGroomTones.json' with { type: 'json' };
import dyes from '../src/unreal/profileHairTones.json' with { type: 'json' };

const sharp = loadSharp();
const colors = process.argv.includes('--all-colors') ? [...Object.keys(dyes), 'groom'] : ['grey'];
const read = url => sharp(fileURLToPath(new URL('../public' + url, import.meta.url)))
  .ensureAlpha().raw().toBuffer({ resolveWithObject: true });

// Use a separate threshold and include the translucent perimeter to catch
// highlights migrating onto the wrong side, even if the histogram matches.
function highlights(data, width, threshold) {
  let first = width, last = 0, energy = 0, center = 0, count = 0;
  const bins = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 100) continue;
    const x = (i >> 2) % width;
    first = Math.min(x, first);
    last = Math.max(x, last);
    const value = Math.round(.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]);
    if (alpha > 160) {
      bins[value]++;
      count++;
    }
    const weight = Math.max(0, value - threshold) * alpha;
    center += x * weight;
    energy += weight;
  }
  assert.ok(energy && count > 50, 'The highlight or the hair is missing');
  for (let i = 1; i < bins.length; i++) bins[i] += bins[i - 1];
  return {
    x: (center / energy - first) / (last - first + 1),
    peak: bins.findIndex(n => n > .995 * (count - 1)),
  };
}

let views = 0;
const scores = new Uint16Array(416 * 448);
const cell = new Uint8ClampedArray(scores.length * 4);
const before = new Uint8ClampedArray(cell.length);
for (const color of colors) {
  let samples = 0, original = 0, corrected = 0, peakError = 0;
  for (const [style, { source, knots }] of Object.entries(tones)) {
    // Omari's dedicated preset is separate from an interchangeable cut.
    if (style === 'omari-fade') continue;
    const face = source === 'original' ? 'isaiah' : source;
    const portrait = await read(hairColorUrl(face, style, color));
    const target = measurePortraitShine(portrait.data, portrait.info.width, color !== 'groom');
    assert.ok(target, style);
    const threshold = target.mid + .4 * target.span;
    const ref = highlights(portrait.data, portrait.info.width, threshold);
    for (const pitch of [0, -8, 10, 20, 30]) {
      let previous, sheet;
      for (let angle = 0; angle < 360; angle += pitch ? 15 : 5) {
        const { name, column, row } = sheetFor(pitch, angle);
        if (previous !== name) {
          sheet = await read(`/assets/profile-orbit/styles/${style}/${name}.webp`);
          previous = name;
        }
        for (let y = 0; y < 448; y++) {
          const offset = ((row * 448 + y) * sheet.info.width + column * 416) * 4;
          cell.set(sheet.data.subarray(offset, offset + 416 * 4), y * 416 * 4);
        }
        shadeProfileHair(cell, knots, color);
        before.set(cell);
        matchPortraitShine(cell, 416, target, scores);
        const old = highlights(before, 416, threshold), now = highlights(cell, 416, threshold);
        original += Math.abs(old.x - ref.x);
        corrected += Math.abs(now.x - ref.x);
        peakError += Math.abs(now.peak - ref.peak);
        samples++;
      }
    }
  }
  assert.ok(corrected < original * .6, color + ' highlights drifted around the head');
  assert.ok(peakError / samples < 2, color + ' highlights lost their peak brightness');
  console.log(`${color} · ${samples} views · horizontal error ${(100 * original / samples).toFixed(1)}% → ${(100 * corrected / samples).toFixed(1)}%`);
  views += samples;
}
console.log(`Verified portrait highlights in ${views} interchangeable hair views.`);

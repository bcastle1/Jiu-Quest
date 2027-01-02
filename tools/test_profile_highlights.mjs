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

// Measure the final 8-bit pixels separately from the exposure calculation.
// Include the translucent perimeter and check tilt and glints independently.
function highlights(data, width, threshold, mid) {
  let fill = 0, fillHeight = 0;
  let first = width, last = 0, energy = 0, center = 0, count = 0;
  let top = data.length, bottom = 0, vertical = 0;
  const bins = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha < 100) continue;
    const x = (i >> 2) % width;
    const y = Math.floor((i >> 2) / width);
    top = Math.min(y, top);
    bottom = Math.max(y, bottom);
    first = Math.min(x, first);
    last = Math.max(x, last);
    const value = Math.round(.2126 * data[i] + .7152 * data[i + 1] + .0722 * data[i + 2]);
    if (alpha > 160) {
      bins[value]++;
      count++;
    }
    // Include the wider pool of light on the temple. Limit the influence
    // of the strongest glints, which already have their own measurement.
    const soft = Math.max(0, Math.min(value, threshold) - mid) ** 2 * alpha;
    fill += soft;
    fillHeight += soft * y;
    const weight = Math.max(0, value - threshold) * alpha;
    center += x * weight;
    vertical += y * weight;
    energy += weight;
  }
  assert.ok(energy && count > 50, 'The highlight or the hair is missing');
  for (let i = 1; i < bins.length; i++) bins[i] += bins[i - 1];
  return {
    x: (center / energy - first) / (last - first + 1),
    fillY: (fillHeight / fill - top) / (bottom - top + 1),
    y: (vertical / energy - top) / (bottom - top + 1),
    strength: energy / (255 * count),
    sheen: bins.findIndex(n => n > .97 * (count - 1)),
    middle: bins.findIndex(n => n > .5 * (count - 1)),
    peak: bins.findIndex(n => n > .995 * (count - 1)),
  };
}

// Each limit is relative to the full visible hair height. A dangling
// braid or swept fringe can disappear behind the head as the view tilts.
const verticalLimits = {
  'braided-updo': .001,
  'twisted-braids': .0045,
  'brush-cut': .116,
  'short-casual': .041,
  'swept-up': .138,
};

let views = 0;
const scores = new Uint16Array(416 * 448);
const cell = new Uint8ClampedArray(scores.length * 4);
const before = new Uint8ClampedArray(cell.length);
for (const color of colors) {
  let samples = 0, original = 0, corrected = 0, peakError = 0, tiltError = 0, midError = 0;
  let sides = 0, sideError = 0, sideFillError = 0;
  let selectedViews = 0, maxWidthError = 0, totalHeightError = 0;
  const shifts = [], deviations = [];
  for (const [style, { source, knots }] of Object.entries(tones)) {
    // Omari has a dedicated preset with no interchangeable portrait sprite.
    if (style === 'omari-fade') continue;
    let heightError = 0, styleViews = 0, sheenError = 0;
    const face = source === 'original' ? 'isaiah' : source;
    const portrait = await read(hairColorUrl(face, style, color));
    const target = measurePortraitShine(portrait.data, portrait.info.width, color !== 'groom');
    assert.ok(target, style);
    const threshold = target.mid + .4 * target.span;
    const ref = highlights(portrait.data, portrait.info.width, threshold, target.mid);
    for (const pitch of [0, -8, 10, 20, 30]) {
      let previous, sheet, last = ref;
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
        matchPortraitShine(cell, 416, target, scores, style);
        const old = highlights(before, 416, threshold, target.mid), now = highlights(cell, 416, threshold, target.mid);
        original += Math.abs(old.x - ref.x);
        const deviation = Math.abs(now.x - ref.x);
        if (style in verticalLimits) {
          const label = `${style} ${color} at ${pitch}°, ${angle}°`;
          maxWidthError = Math.max(maxWidthError, deviation);
          totalHeightError += Math.abs(now.y - ref.y);
          selectedViews++;
          if ((angle >= 60 && angle <= 120) || (angle >= 240 && angle <= 300)) {
            sides++;
            sideError += Math.abs(now.y - ref.y);
            sideFillError += Math.abs(now.fillY - ref.fillY);
          }
          assert.ok(deviation < .0001, label + ' misplaced reflection');
          assert.ok(now.strength > .15 * ref.strength, label + ' reflection too dim');
          assert.ok(Math.abs(now.peak - ref.peak) <= 6, label + ' lost bright strands');
          // At the original worst angle the bright lock is partially hidden.
          // Test both axes together so moving the light up to the crown fails.
          if (style === 'twisted-braids' && pitch === -8 && angle === 300) {
            assert.ok(Math.abs(now.y - ref.y) < .12, label + ' lifted reflection');
          }
          heightError += Math.abs(now.y - ref.y);
          // A given change in brightness is more visible on black hair
          // than on a high-contrast natural or grey swatch.
          sheenError += Math.abs(now.sheen - ref.sheen) / target.span;
          styleViews++;
        }
        deviations.push(deviation);
        corrected += deviation;
        tiltError += Math.abs(now.y - ref.y);
        midError += Math.abs(now.middle - ref.middle);
        if (!pitch && angle) {
          // The viewer switches to the original portrait at zero degrees.
          shifts.push(Math.hypot(now.x - last.x, now.y - last.y));
          last = now;
          if (angle === 355) shifts.push(Math.hypot(now.x - ref.x, now.y - ref.y));
        }
        peakError += Math.abs(now.peak - ref.peak);
        samples++;
      }
    }
    if (style in verticalLimits) {
      const label = style + ' ' + color;
      assert.ok(heightError / styleViews < verticalLimits[style], label + ' vertical drift');
      assert.ok(sheenError / styleViews < (style === 'brush-cut' ? .24 : .05), label + ' lost soft light');
    }
  }
  assert.equal(sides, 330);
  assert.ok(sideError / sides < .087, color + ' steep angle highlight drift');
  assert.ok(sideFillError / sides < .03, color + ' steep angle fill drift');
  console.log(`${color} · ${sides} steep views · highlight height ${(100 * sideError / sides).toFixed(3)}% · fill height ${(100 * sideFillError / sides).toFixed(3)}%`);
  assert.equal(selectedViews, 840);
  assert.ok(totalHeightError / selectedViews < .0575, color + ' braid and short cut vertical drift');
  console.log(`${color} · ${selectedViews} braid and short cut views · worst horizontal ${(100 * maxWidthError).toFixed(4)}% · mean vertical ${(100 * totalHeightError / selectedViews).toFixed(3)}%`);
  const p95 = values => values.sort((a, b) => a - b)[Math.floor(.95 * values.length)];
  assert.ok(corrected < original * .6 && corrected / samples < .003, color + ' horizontal drift');
  assert.ok(p95(deviations) < .01, color + ' off-center highlights');
  assert.ok(tiltError / samples < .06, color + ' vertical drift');
  assert.ok(p95(shifts) < .075, color + ' abrupt highlight movement');
  assert.ok(midError / samples < 2, color + ' middle tones changed');
  assert.ok(peakError / samples < 2, color + ' highlights lost their peak brightness');
  console.log(`${color} · ${samples} views · horizontal error ${(100 * original / samples).toFixed(1)}% → ${(100 * corrected / samples).toFixed(3)}% · vertical error ${(100 * tiltError / samples).toFixed(2)}%`);
  views += samples;
}
console.log(`Verified portrait highlights in ${views} interchangeable hair views.`);

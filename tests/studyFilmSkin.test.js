import assert from 'node:assert/strict';
import test from 'node:test';
import { studySkinTransform, tintStudyRow } from '../src/unreal/clipSkin.js';
import { animationSkinTone } from '../src/unreal/animationCast.js';
import { customizationOptions } from '../src/storage.js';
import { studioSkinTone } from '../src/unreal/athleteSkin.js';

const cast = [studySkinTransform('original', '#543326'), studySkinTransform('tuya', '#f0c3ad')];
const mask = (...roles) => Uint8ClampedArray.from(roles.flatMap(role => [role, role, role, 255]));

test('film tones keep the native pair intact and retain detail under the studio lights', () => {
  for (const id of ['original', 'tuya']) {
    const native = studySkinTransform(id, animationSkinTone(id));
    for (const curve of native) assert.ok(curve.every((v, i) => v === i));
    for (const tone of customizationOptions.skinTones) {
      const curves = studySkinTransform(id, studioSkinTone(tone));
      for (const channel of curves) assert.ok(channel.every((v, i) => !i || v >= channel[i - 1]));
      assert.ok(curves[0][222] > curves[0][200] && curves[0][200] > curves[0][160]);
    }
  }
});

test('the recorded neck and hands take the same tone without staining the collar or hair', () => {
  // Skin, white gi with chroma bleed, cool mat, brown hair and an alpha edge.
  const row = Uint8ClampedArray.from([
    190, 130, 100, 255, 230, 221, 214, 255, 228, 224, 223, 255, 47, 70, 90, 255,
    190, 130, 100, 255, 50, 29, 20, 255, 190, 130, 100, 0, 255, 223, 200, 255,
  ]);
  const before = row.slice();
  tintStudyRow(row, 0, 0, 8, 0, mask(85, 85), 2, cast);
  assert.ok(row[0] < 100 && row[0] > row[1] && row[1] > row[2]);
  assert.deepEqual(row.slice(0, 4), row.slice(16, 20));
  assert.deepEqual(row.slice(4, 16), before.slice(4, 16));
  assert.deepEqual(row.slice(20, 28), before.slice(20, 28));
  assert.ok(Math.abs(row[28] - before[28]) < 8);
});

test('touching athletes transition between adjacent mask cells without a four-pixel step', () => {
  const row = Uint8ClampedArray.from(Array(8).fill([190, 130, 100, 255]).flat());
  tintStudyRow(row, 0, 0, 8, 1, mask(85, 170), 2, cast);
  for (const channel of [0, 1, 2]) {
    const values = row.filter((_, i) => i % 4 === channel);
    const spread = values[7] - values[0];
    assert.ok(spread > 80);
    assert.ok(values.every((v, i) => !i || (v >= values[i - 1] && v - values[i - 1] < spread / 2)));
    assert.equal(values[0], cast[0][channel][[190, 130, 100][channel]]);
    assert.equal(values[7], cast[1][channel][[190, 130, 100][channel]]);
  }
});

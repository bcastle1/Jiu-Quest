import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UNREAL_ATHLETE } from '../src/unreal/athlete.js';
import { frontTorsoField, hasFeminineBody } from '../src/unreal/athleteBody.js';
import { athleteHeadPicture } from '../src/unreal/athleteHeads.js';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';

const { width, height } = UNREAL_ATHLETE;

for (const face of ['original', 'tuya']) {
  test(`Profile fits the ${face} jacket and belt together without shifting the face or legs`, async () => {
    const sharp = loadSharp();
    const picture = athleteHeadPicture({ athleteFace: face });
    const field = frontTorsoField(hasFeminineBody(face));
    const svg = decodeURIComponent(field.slice(field.indexOf(',') + 1));
    const { data, info } = await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [width, height]);
    const offset = (x, y, channel = 0) =>
      Math.round((data[(y * width + x) * info.channels + channel] / 255 - .5) * .08 * width);

    // Sample the actual Unreal wardrobe masks at the shoulder and belt seams.
    async function span(layer, y) {
      const source = readFileSync(new URL('../public' + layer, import.meta.url));
      const row = await sharp(source).extract({ left: 0, top: y, width, height: 1 }).greyscale().raw().toBuffer();
      const fitted = row.map((_, x) => row[x + offset(x, y)]);
      const measure = pixels => pixels.findLastIndex(v => v > 30) - pixels.findIndex(v => v > 30);
      return { before: measure(row), after: measure(fitted) };
    }
    const shoulder = await span(picture.jacket, 420);
    const belt = await span(picture.belt ?? UNREAL_ATHLETE.layers.belt, 750);
    assert.ok(shoulder.after > shoulder.before * 1.05 && shoulder.after < shoulder.before * 1.10);
    assert.ok(belt.after > belt.before * .8 && belt.after < belt.before * .89);
    assert.ok(shoulder.after / belt.after > 1.7 && shoulder.after / belt.after < 1.9);

    // The chest patch, tied knot and hanging tails stay registered to the front panel.
    assert.ok(Math.abs(offset(545, 420)) <= 2);
    assert.ok(Math.abs(offset(400, 765)) <= 6);
    for (const y of [150, 920, 1250, 1670]) {
      for (let x = 0; x < width; x += 4) assert.equal(Math.abs(offset(x, y)), 0);
    }
    for (let y = 250; y < 880; y += 8) {
      for (let x = 0; x < width; x += 8) {
        assert.equal(Math.abs(offset(x, y, 1)), 0, 'no vertical stretch');
        assert.ok(Math.abs(offset(x + 4, y) - offset(x, y)) <= 2, 'continuous seam');
      }
    }
  });
}

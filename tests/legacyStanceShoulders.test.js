import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import { standingMotionShots } from '../src/unreal/standingMotion.data.js';
import { referenceShoulders, standingShoulderFit } from '../src/unreal/standingPoseFit.js';

const sharp = loadSharp();
const neutral = standingMotionShots.find(s => s.moveId === 'standing_stance' && s.performerSide === 'fighter' && s.camera === 'side');
const atlas = sharp(fileURLToPath(standingShoulderFit(neutral).grid));

test('both fighters have smooth shoulders and a fitted belt on each registered camera and wardrobe key', async () => {
  const { data, info } = await atlas.clone().raw().toBuffer({ resolveWithObject: true });
  const seen = new Map();
  for (const shot of standingMotionShots) {
    for (const key of shot.keys ?? [{}]) {
      const pose = { ...shot, ...key };
      const name = pose.wardrobe?.base ?? shot.camera;
      const fit = standingShoulderFit(pose);
      assert.ok(fit, name);
      if (seen.has(name)) {
        assert.deepEqual(fit, seen.get(name));
        continue;
      }
      seen.set(name, fit);
      const { tile: [left, top, w, h], bounds: [x0, y0, x1, y1], scale } = fit;
      assert.ok(left >= 0 && top >= 0 && left + w <= info.width && top + h <= info.height);
      assert.ok(x0 >= 0 && y0 >= 0 && x1 <= shot.width && y1 <= shot.height);
      const step = shot.width / (w - 1);
      assert.equal(step, shot.height / (h - 1));
      const actors = [{drop:0, roll:0, left:0, right:0}, {drop:0, roll:0, left:0, right:0}];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = ((y + top) * info.width + x + left) * info.channels;
        const dx = (data[i] - 128) * scale, dy = (data[i + 1] - 128) * scale;
        if (!dx && !dy) continue;
        assert.ok(x * step > x0 && y * step > y0 && x * step < x1 && y * step < y1, name);
        assert.ok(Math.abs(dx) <= 20 && dy < 12 && dy > -24, name);
        const actor = actors[x < w / 2 ? 0 : 1];
        if (-dy > actor.drop) {
          actor.drop = -dy;
          actor.roll = Math.abs(dx);
        }
        // A bent spine can turn some of the belt's displacement vertical.
        if (y * step > 390 && dy > -11) {
          actor.left = Math.min(actor.left, dx);
          actor.right = Math.max(actor.right, dx);
        }
        // Adjacent samples must stay in order, so the jacket cannot fold through itself.
        for (const stride of [info.channels, info.channels * info.width]) {
          assert.ok(Math.hypot(data[i + stride] - data[i], data[i + stride + 1] - data[i + 1]) * scale < .7 * step, name);
        }
      }
      for (const actor of actors) {
        assert.ok(actor.drop > 10 && actor.roll < 8, name);
        assert.ok(actor.right - actor.left > 15, name + ' missing waist taper');
      }
    }
  }
  assert.equal(new Set([...seen.values()].map(fit => fit.tile.join())).size, seen.size);
});

test('the bow begins and ends with the same shoulder registration as the neutral standing still', async () => {
  const greeting = standingMotionShots.find(s => s.moveId === 'match_greeting');
  const fit = standingShoulderFit(neutral);
  for (const key of [greeting.keys[0], greeting.keys.at(-1)]) {
    assert.deepEqual(standingShoulderFit({ ...greeting, ...key }), fit);
  }
  const [left, top, width, height] = fit.tile;
  const moving = await atlas.clone().extract({left, top, width, height}).raw().toBuffer();
  const still = await sharp(fileURLToPath(referenceShoulders)).raw().toBuffer();
  assert.equal(still.length, moving.length);
  for (let i = 0; i < moving.length; i += 3) {
    const dx = (still[i] - 128) * .06 * neutral.width / 255;
    const dy = (still[i + 1] - 128) * .06 * neutral.height / 255;
    assert.ok(Math.abs(dx - (moving[i] - 128) * fit.scale) < .35);
    assert.ok(Math.abs(dy - (moving[i + 1] - 128) * fit.scale) < .35);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import doubleLeg from '../src/unreal/clipFaceTracks/double-leg.json' with { type: 'json' };
import legHook from '../src/unreal/clipFaceTracks/leg-hook.json' with { type: 'json' };
import { findUnrealClip } from '../src/unreal/techniqueClips.js';
import legHookClip from '../src/unreal/legHookTakedownTrainingClip.js';

const cases = [
  [doubleLeg, findUnrealClip('double_leg', 'fighter', 'side'), 63],
  [legHook, legHookClip, 0],
];

for (const [track, clip, posterFrame] of cases) {
  test(`${clip.moveId} registration matches every frame of its unchanged published source`, async () => {
    const bytes = await readFile(new URL('../public' + clip.video, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), track.sha256);
    assert.deepEqual([track.width, track.height, track.fps, track.frames, track.posterFrame],
      [clip.width, clip.height, clip.fps, clip.frames, posterFrame]);
    assert.equal(track.poses.length, clip.frames);
    for (const [index, pose] of track.poses.entries()) {
      assert.ok(pose.length === 7 && pose.every(Number.isFinite), `frame ${index}`);
      const [x, y, w, h, roll, yaw, opacity] = pose;
      assert.ok(x > w / 2 && x < clip.width - w / 2 && y > h / 2 && y < clip.height - h / 2);
      assert.ok(w > 25 && h > 30 && Math.abs(roll) < 90 && Math.abs(yaw) <= 180);
      assert.ok(opacity >= 0 && opacity <= 1);
    }
    for (const { src, origins, columns, tileWidth, tileHeight } of [track.cleanup, track.occlusion]) {
      const image = await readFile(new URL('../public' + src, import.meta.url));
      assert.equal(image.toString('ascii', 0, 4), 'RIFF');
      assert.equal(image.toString('ascii', 8, 12), 'WEBP');
      assert.equal(image.toString('ascii', 12, 16), 'VP8L', 'native patch pixels retain lossless color and alpha');
      const dimensions = image.readUInt32LE(21);
      assert.equal((dimensions & 0x3fff) + 1, columns * tileWidth);
      assert.equal(((dimensions >>> 14) & 0x3fff) + 1, Math.ceil(clip.frames / columns) * tileHeight);
      assert.equal(origins.length, clip.frames);
      assert.ok(origins.every(([x, y]) => x >= 0 && y >= 0 && x + tileWidth <= clip.width && y + tileHeight <= clip.height));
    }
  });
}
test('video occlusion and head turn follow the original white-gi athlete', () => {
  for (let i = 0; i < doubleLeg.frames; i++) {
    const hidden = (i >= 39 && i <= 45) || (i >= 61 && i <= 67);
    assert.equal(doubleLeg.poses[i][6], hidden ? 0 : 1, `Double Leg frame ${i}`);
  }
  assert.ok(legHook.poses[0][5] > 0 && legHook.poses[0][5] < 40);
  assert.ok(legHook.poses[87][5] > 130, 'the white athlete turns away during the descent');
});

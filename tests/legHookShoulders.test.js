import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import clip from '../src/unreal/legHookTakedownTrainingClip.js';
import { clipFaceTrack } from '../src/unreal/clipFace.js';

test('the Leg Hook draft keeps its 99-frame face and body registration and first-frame poster', async () => {
  assert.deepEqual([clip.width, clip.height, clip.frames, clip.fps, clip.durationSeconds], [1280, 720, 99, 30, 3.3]);
  assert.equal(clipFaceTrack(clip)?.name, 'leg-hook');
  for (const [path, size, hash] of [[clip.video, clip.bytes, clip.sha256], [clip.poster, clip.posterBytes, clip.posterSha256]]) {
    const data = await readFile(new URL('../public' + path, import.meta.url));
    assert.equal(data.length, size);
    assert.equal(createHash('sha256').update(data).digest('hex'), hash);
    assert.ok(path.includes(hash.slice(0, 12)));
  }
});

test('both Leg Hook sleeves slope down from the neck at the opening clinch', async () => {
  const sharp = loadSharp();
  const rgb = await sharp(await readFile(new URL('../public' + clip.poster, import.meta.url)))
    .removeAlpha().raw().toBuffer();
  // The pale grey background lies between the white and navy jackets in
  // the red channel. Sample a short run to ignore single compression pixels.
  function edge(x, y, isGi) {
    for (let row = y; row < y + 45; row++) {
      let hits = 0;
      for (let i = x; i < x + 7; i++) if (isGi(rgb[(row * clip.width + i) * 3])) hits++;
      if (hits >= 4) return row;
    }
    assert.fail('Missing jacket edge at ' + x);
  }
  const white = x => edge(x, 165, r => r > 194);
  const navy = x => edge(x, 100, r => r < 72);
  assert.ok(white(700) >= 181 && white(700) > white(706) + 4);
  assert.ok(navy(833) >= 118 && navy(833) > navy(820) + 6);
});

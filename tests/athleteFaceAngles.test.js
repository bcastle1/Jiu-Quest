import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import atlas from '../src/unreal/athleteFaceAngles.json' with { type: 'json' };
import { ATHLETE_FACES } from '../src/unreal/athleteHeadOptions.js';

test('every published face has five distinct angles with valid skull registration and transparent WebP imagery', async () => {
  assert.deepEqual(Object.keys(atlas.faces).sort(), ATHLETE_FACES.map(face => face.id).sort());
  for (const [id, face] of Object.entries(atlas.faces)) {
    assert.equal(face.views.length, 5, id);
    assert.equal(new Set(face.views.map(view => view.url)).size, 5, id);
    assert.equal(face.views.filter(view => view.yaw === 0).length, 1, id);
    for (const view of face.views) {
      const [x, y, w, h] = view.skull;
      const [width, height] = view.size;
      assert.ok(view.skull.every(Number.isFinite) && x > 0 && x < width && y > 0 && y < height, view.url);
      assert.ok(w > 35 && w < width * 1.1 && h > 60 && h < height * 1.1, view.url);
      assert.ok(Math.abs(view.yaw) <= 180 && Math.abs(view.roll) < 30, view.url);
      const webp = await readFile(new URL('../public' + view.url, import.meta.url));
      assert.equal(webp.toString('ascii', 8, 12), 'WEBP');
      assert.equal(webp.toString('ascii', 12, 16), 'VP8X');
      assert.ok(webp[20] & 0x10, 'Missing alpha in ' + view.url);
      assert.equal(webp.readUIntLE(24, 3) + 1, width);
      assert.equal(webp.readUIntLE(27, 3) + 1, height);
      if (view.source.projectionType !== 'native') continue;
      const p = view.source.projection;
      for (const key of ['leftEye', 'rightEye', 'leftEar', 'rightEar', 'nose', 'chin']) {
        const xyz = [...face.landmarks3d[key], 1];
        const clip = p.map(row => row.reduce((sum, value, i) => sum + value * xyz[i], 0));
        const [u, v] = view.landmarks[key];
        assert.ok(clip[2] > 0 && Math.hypot(clip[0] / clip[2] - u, clip[1] / clip[2] - v) < 1, id + ' ' + key);
      }
    }
  }
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { moves } from '../src/data/curriculum.js';
import { gameplayClipViews, usesIllustrations } from '../src/unreal/gameplayClips.js';
import { resolveArenaClipPlayback, unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import { chooseTechniquePicture } from '../src/unreal/techniquePicture.js';
import studies from '../src/unreal/techniqueStudies.json' with { type: 'json' };
import assets from '../src/unreal/studyAssets.json' with { type: 'json' };

test('each fitted lesson opens its own film and follows the winning gi in Arena', () => {
  const ids = new Set();
  for (const { slug, frames, fps } of studies) {
    const clipMoveId = unrealClipMoveId(slug);
    assert.ok(!ids.has(clipMoveId), slug);
    ids.add(clipMoveId);
    const move = moves.find(entry => entry.id === slug);
    assert.ok(move, `Missing Training lesson for ${slug}`);
    const picture = options => chooseTechniquePicture({ engine: 'unity', clipMoveId, views: gameplayClipViews, ...options });
    assert.deepEqual(picture(), { kind: 'clip', moveId: clipMoveId, performerSide: 'fighter', camera: 'film' });
    for (const performerSide of ['fighter', 'opponent']) {
      const result = { move, actorIsPlayer: performerSide === 'fighter', startedFrom: move.starts[0], animationSucceeded: true };
      const playback = resolveArenaClipPlayback(result);
      assert.deepEqual(playback, { clipMoveId, performerSide });
      assert.deepEqual(picture(playback), { kind: 'clip', moveId: clipMoveId, performerSide, camera: 'film' });
      const [take] = gameplayClipViews(clipMoveId, performerSide);
      assert.equal(take.video, `/assets/unreal-studies/${slug}-${performerSide}.mp4`);
      assert.equal(take.viewer, `/armbar/?technique=${slug}&performer=${performerSide}`);
      assert.equal(take.durationSeconds, frames / fps);
      assert.equal(resolveArenaClipPlayback({ ...result, animationSucceeded: false }), null);
      for (const startedFrom of move.starts.slice(1)) {
        const alternate = resolveArenaClipPlayback({ ...result, startedFrom });
        assert.deepEqual(alternate, startedFrom === move.arenaSetupFrom ? playback : null, slug);
      }
    }
  }
});

test('the winning athlete performs each defense in the packed poses', () => {
  // Each matrix maps a bind-pose landmark in centimetres to its frame position.
  // The winner owns joints 0–64 even when the rival wins the exchange.
  function take(slug) {
    const file = assets['take-' + slug];
    const data = gunzipSync(readFileSync(new URL('../public/assets/study-cast/' + file, import.meta.url)));
    const frames = data.readUInt32LE(8);
    assert.equal(frames, studies.find(study => study.slug === slug).frames);
    const poses = new Float32Array(data.buffer, data.byteOffset + 104 + frames * 16, frames * 134 * 12);
    return (frame, joint, x, y, z, axis = 2) => {
      const index = frame === 'finish' ? frames - 1 : frame === 'start' ? 0 : frame;
      const i = (index * 134 + joint) * 12 + axis * 4;
      return poses[i] * x + poses[i + 1] * y + poses[i + 2] * z + poses[i + 3];
    };
  }

  const escape = take('elbow-escape-fish-hook');
  const hips = (frame, actor) => escape(frame, actor * 65 + 1, 0, -37, 91.9);
  assert.ok(hips('start', 0) < hips('start', 1), 'the defender starts under mount');
  assert.ok(hips('finish', 0) < hips('finish', 1), 'the defender remains underneath');
  for (const [foot, x] of [[57, 11.43], [62, -11.43]]) {
    assert.ok(escape('start', foot, x, -41.45, 5.65) < hips('start', 1));
    assert.ok(escape('finish', foot, x, -41.45, 5.65) > hips('finish', 1), 'both feet rise around the partner');
  }
  // The near forearm crosses the nape during the hip switch. Check the
  // midpoint, since both ends can clear the head while the sleeve clips it.
  for (let frame = 150; frame <= 231; frame++) {
    const offset = [0, 1, 2].map(axis => {
      const elbow = escape(frame, 7, 46.30, -40, 142.55, axis);
      const wrist = escape(frame, 8, 70.65, -39.24, 142.55, axis);
      return (elbow + wrist) / 2 - escape(frame, 119, 0, -34.4, 157, axis);
    });
    // Measure along the head's own Y axis as it rolls through the hip
    // switch. A fixed world Y distance misses lateral changes in the grip.
    const headY = [0, 1, 2].map(axis =>
      escape(frame, 119, 0, 1, 0, axis) - escape(frame, 119, 0, 0, 0, axis));
    const depth = offset.reduce((sum, x, axis) => sum + x * headY[axis], 0) / Math.hypot(...headY);
    assert.ok(depth < -14 && Math.hypot(...offset) > 17, 'forearm clears the head at frame ' + frame);
  }

  const defense = take('guillotine-defense');
  const head = actor => defense('start', actor * 65 + 54, 0, -34.4, 157);
  const chest = actor => defense('finish', actor * 65 + 4, 0, -32, 128.1);
  assert.ok(head(0) < head(1), 'the defender starts with the head trapped low');
  assert.ok(chest(0) > chest(1), 'the defender finishes on top');
});

test('Guillotine Defense has its own performance for either winning side', () => {
  for (const side of ['fighter', 'opponent']) {
    const [choke] = gameplayClipViews(unrealClipMoveId('guillotine-choke'), side);
    const [clip] = gameplayClipViews(unrealClipMoveId('guillotine-defense'), side);
    assert.equal(choke.viewer, '/armbar/?technique=guillotine-choke&performer=' + side);
    assert.equal(clip.viewer, '/armbar/?technique=guillotine-defense&performer=' + side);
    assert.notEqual(clip.viewer, choke.viewer);
    assert.notEqual(clip.video, choke.video);
  }
});

test('normal gameplay reserves animations for fitted lessons and uses illustrations for all others', () => {
  const filmed = new Set([...studies.map(({slug}) => slug), 'straight-armlock-mount']);
  for (const move of moves) {
    for (const side of ['fighter', 'opponent']) {
      const views = gameplayClipViews(unrealClipMoveId(move.id), side, '');
      assert.deepEqual(views.map(clip => [clip.kind, clip.slug]), filmed.has(move.id) ? [['film', move.id]] : []);
    }
  }
  assert.ok(usesIllustrations(''));
  assert.ok(usesIllustrations('?view=training'));
  assert.equal(usesIllustrations('?studies=off'), false);
  assert.equal(usesIllustrations('?engine=unity'), false);
  assert.equal(usesIllustrations('?engine=snapshot'), false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { moves } from '../src/data/curriculum.js';
import { gameplayClipViews, usesIllustrations } from '../src/unreal/gameplayClips.js';
import { resolveArenaClipPlayback, unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import { chooseTechniquePicture } from '../src/unreal/techniquePicture.js';
import studies from '../src/unreal/techniqueStudies.json' with { type: 'json' };

test('each fitted lesson opens its own film and follows the winning gi in Arena', () => {
  const ids = new Set();
  for (const { slug, frames, fps } of studies) {
    const clipMoveId = unrealClipMoveId(slug);
    assert.ok(!ids.has(clipMoveId), slug);
    ids.add(clipMoveId);
    const move = moves.find(entry => entry.id === slug);
    if (slug === 'hip-toss') {
      assert.equal(move, undefined);
      assert.equal(gameplayClipViews(clipMoveId)[0].viewer, '/armbar/?technique=hip-toss&performer=fighter');
      continue;
    }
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
        assert.equal(resolveArenaClipPlayback({ ...result, startedFrom }), null);
      }
    }
  }
});

test('Guillotine Defense never borrows the choke performance', () => {
  const choke = gameplayClipViews(unrealClipMoveId('guillotine-choke'))[0];
  assert.equal(choke.viewer, '/armbar/?technique=guillotine-choke&performer=fighter');
  for (const clip of gameplayClipViews(unrealClipMoveId('guillotine-defense'))) {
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

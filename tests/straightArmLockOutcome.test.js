import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { allMoves } from '../src/data/curriculum.js';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { chooseTechniquePicture } from '../src/unreal/techniquePicture.js';
import { resolveArenaClipPlayback, unrealClipMoveId } from '../src/unreal/techniqueIds.js';

const move = allMoves.find((entry) => entry.id === 'straight-armlock-mount');
const clipMoveId = unrealClipMoveId(move.id);

test('Straight Arm Lock shows the wide finish in Training and the winning athlete’s take in Arena', () => {
  const choose = (options) => chooseTechniquePicture({ clipMoveId, engine: 'unity', views: gameplayClipViews, ...options });
  assert.equal(move.name, 'Straight Arm Lock');
  assert.equal(choose({}).camera, 'wide');
  assert.equal(choose({}).performerSide, 'fighter');
  for (const [actorIsPlayer, performerSide] of [[true, 'fighter'], [false, 'opponent']]) {
    const selection = resolveArenaClipPlayback({ move, animationSucceeded: true, actorIsPlayer, startedFrom: move.starts[0] });
    assert.deepEqual(choose(selection), { kind: 'clip', moveId: clipMoveId, performerSide, camera: 'wide' });
    const views = gameplayClipViews(clipMoveId, performerSide);
    assert.deepEqual(views.map(({ kind, camera }) => [kind, camera]), [['outcome', 'wide']]);
    assert.equal(views[0].video, `/assets/unreal-outcomes/straight-armlock/${performerSide}-wide.mp4`);
    assert.equal(views[0].loops, false);
  }
  assert.deepEqual(gameplayClipViews(clipMoveId, 'referee'), []);
  for (const engine of ['unity', 'snapshot']) assert.equal(choose({ search: `?engine=${engine}` }).kind, 'engine');
  assert.equal(choose({ engine: 'unreal' }).kind, 'engine');
});

test('each winner has a distinct pinned fast-start video and matching poster', () => {
  const hashes = new Set();
  for (const performerSide of ['fighter', 'opponent']) {
    const [clip] = gameplayClipViews(clipMoveId, performerSide);
    assert.deepEqual([clip.width, clip.height, clip.fps], [1280, 720, 30]);
    assert.ok(Number.isInteger(clip.frames) && clip.frames > 1);
    assert.ok(Math.abs(clip.frames / clip.fps - clip.durationSeconds) < 0.001);
    for (const [url, bytes, sha] of [[clip.video, clip.bytes, clip.sha256], [clip.poster, clip.posterBytes, clip.posterSha256]]) {
      const media = readFileSync(new URL(`../public${url}`, import.meta.url));
      assert.equal(media.length, bytes);
      assert.equal(createHash('sha256').update(media).digest('hex'), sha);
      if (url === clip.video) {
        assert.equal(media.toString('ascii', 4, 8), 'ftyp');
        assert.ok(media.indexOf('moov') > 0 && media.indexOf('moov') < media.indexOf('mdat'));
      } else {
        assert.equal(media.toString('ascii', 8, 12), 'WEBP');
      }
      hashes.add(sha);
    }
  }
  assert.equal(hashes.size, 4);
});

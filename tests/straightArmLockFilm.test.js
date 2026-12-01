import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { allMoves } from '../src/data/curriculum.js';
import { techniqueNote } from '../src/unreal/clipPlayback.js';
import { STRAIGHT_ARM_LOCK_CLIP_ID, gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { chooseTechniquePicture, techniqueClipReady } from '../src/unreal/techniquePicture.js';
import { resolveArenaClipPlayback, unrealClipMoveId } from '../src/unreal/techniqueIds.js';

const move = allMoves.find((entry) => entry.id === 'straight-armlock-mount');
const clipMoveId = unrealClipMoveId(move.id);
const FOLDER = '/assets/unreal-films/straight-armlock';
// The corrected nine-second render the owner supplied on December 1, 2026
// (JiuQuest-nine-second-wardrobe-revision.mp4). The fighter's film is that file.
const OWNER_FILM_SHA256 = '3ff584d07b2228fd81934d590fd6f75ebaa692db5a48cf1f7d1c3498ff6f83e3';
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Straight Arm Lock plays the film of the whole technique in Training and the winning athlete’s take in the Arena', () => {
  const choose = (options) => chooseTechniquePicture({ clipMoveId, engine: 'unity', views: gameplayClipViews, ...options });
  assert.equal(move.name, 'Straight Arm Lock');
  assert.equal(clipMoveId, STRAIGHT_ARM_LOCK_CLIP_ID);
  assert.equal(techniqueClipReady(clipMoveId, gameplayClipViews), true);
  // Training shows the player's athlete performing it.
  assert.deepEqual(choose({}), { kind: 'clip', moveId: clipMoveId, performerSide: 'fighter', camera: 'film' });
  for (const [actorIsPlayer, performerSide] of [[true, 'fighter'], [false, 'opponent']]) {
    const selection = resolveArenaClipPlayback({ move, animationSucceeded: true, actorIsPlayer, startedFrom: move.starts[0] });
    assert.deepEqual(choose(selection), { kind: 'clip', moveId: clipMoveId, performerSide, camera: 'film' });
    const views = gameplayClipViews(clipMoveId, performerSide);
    assert.deepEqual(views.map(({ kind, camera, loops, draft }) => [kind, camera, loops, draft]), [['film', 'film', false, undefined]]);
  }
  assert.deepEqual(gameplayClipViews(clipMoveId, 'referee'), []);
  // An explicit engine choice still turns it off, and the local live preview never shows it.
  for (const engine of ['unity', 'snapshot']) assert.equal(choose({ search: `?engine=${engine}` }).kind, 'engine');
  assert.equal(choose({ engine: 'unreal' }).kind, 'engine');
});

test('each winner has its own nine-second film, pinned and named by its hash, with a matching poster', () => {
  const hashes = new Set();
  const published = [];
  for (const performerSide of ['fighter', 'opponent']) {
    const [clip] = gameplayClipViews(clipMoveId, performerSide);
    // All 270 frames at 30 frames a second: the whole technique, not its last moments.
    assert.deepEqual([clip.width, clip.height, clip.fps, clip.frames, clip.durationSeconds], [1280, 720, 30, 270, 9]);
    assert.equal(clip.video, `${FOLDER}/${performerSide}-${clip.sha256.slice(0, 12)}.mp4`);
    assert.equal(clip.poster, `${FOLDER}/${performerSide}-${clip.posterSha256.slice(0, 12)}.webp`);
    for (const [url, bytes, sha] of [[clip.video, clip.bytes, clip.sha256], [clip.poster, clip.posterBytes, clip.posterSha256]]) {
      const media = readFileSync(new URL(`../public${url}`, import.meta.url));
      assert.equal(media.length, bytes);
      assert.equal(createHash('sha256').update(media).digest('hex'), sha);
      if (url === clip.video) {
        assert.equal(media.toString('ascii', 4, 8), 'ftyp');
        assert.ok(media.indexOf('moov') > 0 && media.indexOf('moov') < media.indexOf('mdat'), 'the index comes before the media');
      } else {
        assert.equal(media.toString('ascii', 8, 12), 'WEBP');
      }
      hashes.add(sha);
      published.push(url.slice(FOLDER.length + 1));
    }
  }
  assert.equal(hashes.size, 4);
  // The fighter's film is the corrected render itself, byte for byte.
  assert.equal(gameplayClipViews(clipMoveId, 'fighter')[0].sha256, OWNER_FILM_SHA256);
  // Nothing else is published beside the two films, and the 2.5-second match finish is gone.
  assert.deepEqual(readdirSync(new URL(`../public${FOLDER}`, import.meta.url)).sort(), published.sort());
  assert.equal(existsSync(new URL('../public/assets/unreal-outcomes', import.meta.url)), false);
});

test('the film is headed as the full technique, is studied like any technique clip and says how it was made', () => {
  assert.equal(techniqueNote({ film: true }), 'Animated in Maya and rendered in Unreal Engine. Playback does not award points or training repetitions.');
  assert.equal(techniqueNote({ film: true, reducedMotion: true }), 'Animated in Maya and rendered in Unreal Engine. Playback does not award points or training repetitions. Reduced motion is on; press Play when ready.');
  // A film says nothing either way about a coach's review, whatever its row holds.
  assert.equal(techniqueNote({ film: true, choreographyReviewed: false }), techniqueNote({ film: true }));

  const app = source('src/App.jsx');
  assert.match(app, /const showingFilm = movementPreview && clipMoveId === STRAIGHT_ARM_LOCK_CLIP_ID;/);
  assert.match(app, /\{showingFilm \? \(\s*<span>\s*<h3>Full technique<\/h3>\s*<p>The whole technique from start to finish, from the mount to the arm lock\. Follow the steps below as it plays\.<\/p>\s*<\/span>/);

  const stage = source('src/components/UnrealClipStage.jsx');
  assert.match(stage, /const film = clip\?\.kind === 'film';/);
  // One directed shot: the spoken label names no camera.
  assert.match(stage, /aria-label=\{film \? `\$\{title\}\. \$\{performerName\} performs the whole technique, from start to finish\. \$\{fighterName\} in the white gi and \$\{opponentName\} in the navy gi\.` : /);
  // Training offers the speeds and the scrubber, as for every technique clip.
  assert.match(stage, /\{study && \(\s*<div className="unreal-clip-speeds" role="group" aria-label="Playback speed">/);
  assert.match(stage, /\{study && \(\s*<input\s+className="unreal-clip-scrubber"/);
  assert.match(stage, /const performs = \(side\) => \(side === performerSide \? ' · performs the technique' : ''\);/);
  // Nothing is left of the match finish the film replaced.
  for (const text of [app, stage, source('src/unreal/clipPlayback.js'), source('src/unreal/gameplayClips.js')]) {
    assert.doesNotMatch(text, /Match finish|· wins|· taps|unreal-outcomes|kind === 'outcome'/);
  }
});

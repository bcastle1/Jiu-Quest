import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { allMoves } from '../src/data/curriculum.js';
import { techniqueNote } from '../src/unreal/clipPlayback.js';
import { clipFaceTrack } from '../src/unreal/clipFace.js';
import { STRAIGHT_ARM_LOCK_CLIP_ID, gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { chooseTechniquePicture, techniqueClipReady } from '../src/unreal/techniquePicture.js';
import { resolveArenaClipPlayback, unrealClipMoveId } from '../src/unreal/techniqueIds.js';

const move = allMoves.find((entry) => entry.id === 'straight-armlock-mount');
const clipMoveId = unrealClipMoveId(move.id);
const FOLDER = '/assets/unreal-films/straight-armlock';
const PERFORMANCE_SHA256 = {
  fighter: '30c11cc4c3d894b7138a76d3a812eda7775b0fbf46ad78f75384d449e02e2464',
  opponent: '454962c077482aebde992c1bf093501a7fdb0ae1142b89cfb3c0f4f8ede7fb13',
};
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

test('the default mounted film and poster follow the fitted study for each winner', () => {
  const hashes = new Set();
  for (const side of ['fighter', 'opponent']) {
    const [clip] = gameplayClipViews(clipMoveId, side);
    const base = `/assets/unreal-studies/straight-armlock-mount-${side}`;
    assert.equal(clip.video, base + '.mp4');
    assert.equal(clip.poster, base + '.webp');
    assert.equal(clip.viewer, `/armbar/?technique=straight-armlock-mount&performer=${side}`);
    assert.deepEqual([clip.width, clip.height, clip.fps, clip.frames, clip.durationSeconds], [1280, 720, 24, 321, 13.375]);
    assert.equal(typeof clip.loadPlayer, 'function');
    assert.equal(clipFaceTrack(clip), null, 'original face tracks cannot be applied to a different render');
    assert.equal(gameplayClipViews(clipMoveId, side, '?studies=on')[0], clip);
    for (const [url, bytes, sha] of [[clip.video, clip.bytes, clip.sha256], [clip.poster, clip.posterBytes, clip.posterSha256]]) {
      const media = readFileSync(new URL(`../public${url}`, import.meta.url));
      assert.equal(media.length, bytes);
      assert.equal(createHash('sha256').update(media).digest('hex'), sha);
      hashes.add(sha);
    }
  }
  assert.equal(hashes.size, 4);
});

test('studies=off keeps the original film, registered face track and first-frame poster for each winner', () => {
  const hashes = new Set();
  const published = [];
  for (const performerSide of ['fighter', 'opponent']) {
    const [clip] = gameplayClipViews(clipMoveId, performerSide, '?studies=off');
    assert.equal(clip.sha256, PERFORMANCE_SHA256[performerSide]);
    assert.equal(clipFaceTrack(clip)?.name, `film-${performerSide}`);
    assert.deepEqual([clip.width, clip.height, clip.fps, clip.frames, clip.durationSeconds], [1280, 720, 24, 321, 13.375]);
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
  assert.deepEqual(readdirSync(new URL(`../public${FOLDER}`, import.meta.url)).sort(), published.sort());
  assert.equal(existsSync(new URL('../public/assets/unreal-outcomes', import.meta.url)), false);
});

test('the film is headed as the full technique, is studied like any technique clip and says how it was made', () => {
  assert.equal(techniqueNote({ film: true }), 'Original animation by Rotoedge. Playback does not award points or training repetitions.');
  assert.equal(techniqueNote({ film: true, reducedMotion: true }), 'Original animation by Rotoedge. Playback does not award points or training repetitions. Reduced motion is on; press Play when ready.');
  // A film says nothing either way about a coach's review, whatever its row holds.
  assert.equal(techniqueNote({ film: true, choreographyReviewed: false }), techniqueNote({ film: true }));

  const app = source('src/App.jsx');
  assert.match(app, /const showingFilm = movementPreview && clipMoveId === STRAIGHT_ARM_LOCK_CLIP_ID;/);
  assert.match(app, /\{showingFilm \? \(\s*<span>\s*<h3>Full technique<\/h3>\s*<p>The whole technique from start to finish, from the mount to the arm lock\. Follow the steps below as it plays\.<\/p>\s*<\/span>/);

  const stage = source('src/components/UnrealClipStage.jsx');
  assert.match(stage, /const film = clip\?\.kind === 'film';/);
  // One directed shot: the spoken label names no camera.
  assert.match(stage, /aria-label=\{settledPosition \|\| \(film \? `\$\{title\}\. \$\{performerName\} performs the whole technique, from start to finish\. \$\{fighterName\} in the \$\{wardrobe\.fighter\.gi\} gi and \$\{opponentName\} in the \$\{wardrobe\.opponent\.gi\} gi\.` : /);
  // Training offers the speeds and the scrubber, as for every technique clip.
  assert.match(stage, /\{study && \(\s*<div className="unreal-clip-speeds" role="group" aria-label="Playback speed">/);
  assert.match(stage, /\{study && \(\s*<input\s+className="unreal-clip-scrubber"/);
  assert.match(stage, /const performs = \(side\) => \(!settledPosition && side === performerSide \? ' · performs the technique' : ''\);/);
  // Nothing is left of the match finish the film replaced.
  for (const text of [app, stage, source('src/unreal/clipPlayback.js'), source('src/unreal/gameplayClips.js')]) {
    assert.doesNotMatch(text, /Match finish|· wins|· taps|unreal-outcomes|kind === 'outcome'/);
  }
});

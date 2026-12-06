import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { arenaPlaybackClip } from '../src/arena/playbackClip.js';
import { findUnrealClip } from '../src/unreal/techniqueClips.js';

test('the default Arena stance and greeting have matching dojo videos and posters', () => {
  const reviewed = [
    { move: 'standing_stance', camera: 'side',
      video: '9ec4bd93483b1a8e7a15b0cd9f8e7d36262f3f2f287c11c31e6678d4ab12dd5b',
      poster: 'a229ab1e5eb1479de11299c88752677d845c88a9a4e6586c4739bfbba447cf2e' },
    { move: 'standing_stance', camera: 'front',
      video: '726e16b81f9be8951cd986155ef9a7780777eb4c86e69f632f7ba0ba6d911b2b',
      poster: '03ee87c41702e849a86716087614d23cef7fdc5a19878790414a9171c66f0b4e' },
    { move: 'match_greeting', camera: 'side',
      video: 'd929dc64740226a162373b7ef562ae9e5daf34f597465849ad157b41454d3dfb',
      poster: 'a5591de56376bed2f5043e69740ec9fc46598655e47b8d1e950c55463e3e9d6b' },
  ];
  for (const { move, camera, video, poster } of reviewed) {
    const original = findUnrealClip(move, 'fighter', camera);
    const playback = arenaPlaybackClip(original);
    assert.equal(playback.setting, 'indoor-dojo');
    const base = `/assets/arena/dojo/${move}/fighter-${camera}`;
    assert.deepEqual([playback.video, playback.poster], [`${base}.mp4`, `${base}.webp`]);
    for (const [file, sha256] of [[playback.video, video], [playback.poster, poster]]) {
      const bytes = readFileSync(new URL(`../public${file}`, import.meta.url));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, file);
    }
    for (const field of ['frames', 'fps', 'durationSeconds', 'width', 'height', 'loops']) {
      assert.equal(playback[field], original[field], field);
    }
  }
});

test('unavailable views, other clips and newly imported takes keep their original media', () => {
  const standard = findUnrealClip('standing_stance');
  for (const original of [
    findUnrealClip('match_greeting', 'fighter', 'front'),
    findUnrealClip('standing_stance', 'opponent'),
    findUnrealClip('stance_karate'),
    { ...standard, sha256: 'new-take' },
  ]) {
    assert.equal(arenaPlaybackClip(original), original);
  }
});

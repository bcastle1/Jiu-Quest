import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { arenaPlaybackClip } from '../src/arena/playbackClip.js';
import { findUnrealClip } from '../src/unreal/techniqueClips.js';

test('the default Arena stance and greeting have matching dojo videos and posters', () => {
  const reviewed = [
    { move: 'standing_stance', camera: 'side',
      video: '1a7bbadf09fafc629dbf1cffbe9253c126a6000ef7552f12bac614ca14697a69',
      poster: '682ebae8d9d6d0d1dcd24e5b8d39e8ed78bdec8217076aeedf054b6314356e3b' },
    { move: 'standing_stance', camera: 'front',
      video: 'f23b245fada111282fed2db4399ff895b129c48199515cc9d55f0ee37e9cd87d',
      poster: '3df298a04efb25161d2562d3851d8351eb234059fcd2e54acf22017bca747f6f' },
    { move: 'match_greeting', camera: 'side',
      video: '0c5c060a36cb5f53408136f6f3f8670d0a8563b060a0ac5d5c6eedb1477d2048',
      poster: '624dd6c1bdeb3e8f20629ff21d6c90909ee19a0b305033e5e979fe0c08e2e886' },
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

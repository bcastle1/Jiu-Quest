import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { arenaPlaybackClip } from '../src/arena/playbackClip.js';
import { findUnrealClip } from '../src/unreal/techniqueClips.js';

test('the default Arena stance and greeting have matching dojo videos and posters', () => {
  const reviewed = [
    { move: 'standing_stance', camera: 'side',
      video: '5a20887782affbc375efe996ae8f457044da82230c413d856ceb4e88309b9fd9',
      poster: 'c66f0328483bcc7c4542f98c2fa55982c5e8d104650f16b053701103aca59401' },
    { move: 'standing_stance', camera: 'front',
      video: '0ee42d33cb59154eb17d0f78bdccf90d5cee326ed0ed1df97ea623bb3b357e0a',
      poster: '588906270d763473fb60d5af76d7aa13df68e927214da3241007d6b5f4bfd204' },
    { move: 'match_greeting', camera: 'side',
      video: 'f405b6c32be4d12ee579ae0a0204dae1ed2a2726c0618355532c71bd91c6aa83',
      poster: 'de99530bdb5d552da6663bf55e22367b3a9703c2bc154f24e97b1658ecf747da' },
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

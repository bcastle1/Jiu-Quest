import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { arenaPlaybackClip } from '../src/arena/playbackClip.js';
import { findUnrealClip } from '../src/unreal/techniqueClips.js';

test('the default Arena stance and greeting have matching dojo videos and posters', () => {
  const reviewed = [
    { move: 'standing_stance', camera: 'side',
      video: '99e1bf54ca3b3021e6205d93cb1e5d36c3c9ea1c57505e82a2a181eacf6b4a46',
      poster: 'e7036af28bd5c72deda96052bb83fa4974a06361aff887e61b29782f620bffe2' },
    { move: 'standing_stance', camera: 'front',
      video: 'a90f42ee70f0d428a8497eba804ae3d3ed89e4aa3fe837f8b2d5d50162e923c4',
      poster: 'cd9e54c3b2cfb4d00d1fb6ddcdcc010ad4a6a4dcd619aa94881703fee7dd5963' },
    { move: 'match_greeting', camera: 'side',
      video: '825cf36b28430ea9264f50f469bc14d5c7ae161396073fd1de4cf6eaf72bcd6f',
      poster: '12387c78c0c4353d45f70d3ff9b9e90717d416ab46c9e138936c49182fed08c1' },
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

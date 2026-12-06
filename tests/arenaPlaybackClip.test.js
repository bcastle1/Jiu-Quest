import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { arenaPlaybackClip } from '../src/arena/playbackClip.js';
import { findUnrealClip } from '../src/unreal/techniqueClips.js';

test('the default Arena stance and greeting have matching dojo videos and posters', () => {
  const reviewed = [
    { move: 'standing_stance', camera: 'side',
      video: '670f44e5b7e768dbc2a414472cee9fd18a8c93f911d6c743d63375465fd6a3ff',
      poster: '529122ae3240544b0309f7f8c6dd0024aee1c96f1b60056e7b847169d6d8fc11' },
    { move: 'standing_stance', camera: 'front',
      video: 'b8b61185b33d56e8afedd05b9029e312a4c2a0333ef25b1a108fb7e715d58842',
      poster: '9bc8103fd707acc8286e56369edf0c1f207f5d3fe2167357cd2a364a6be5a719' },
    { move: 'match_greeting', camera: 'side',
      video: 'd39fe782b41558ac09124880588b8174a0f2c7c6638343f5d76efec56a99bbfa',
      poster: '17ad474c3bbaec53ca513c6af7d605ff00cd3704d2e03846deca06f3baf83a7c' },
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

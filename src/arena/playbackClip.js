// Each dojo render matches the timing of a specific source clip. The greeting
// opens and settles into the dojo stance. A newer import plays as delivered.
const dojoSources = Object.freeze({
  'standing_stance/fighter-side': 'a32ef1110b4b59ededd2aa9a701986b6fabfe98046186bd5d58128e013948b13',
  'standing_stance/fighter-front': '35f8014e0259ba23ffdc40c87ad2d23bb287eb8e5b7fa69d4c7ec30d915582e7',
  'match_greeting/fighter-side': '6ea0fe2a32c4a032b048611e871c014f0c93bc342003198ddfcc4960b5eeea73',
});

export function arenaPlaybackClip(clip) {
  if (!clip) return clip;
  const { moveId, performerSide, camera, width, height, frames, fps, durationSeconds, loops } = clip;
  const name = `${moveId}/${performerSide}-${camera}`;
  const sourceHash = dojoSources[name];
  if (!sourceHash || sourceHash !== clip.sha256) return clip;
  const base = `/assets/arena/dojo/${name}`;
  return {
    moveId, performerSide, camera,
    width, height, frames, fps, durationSeconds, loops,
    setting: 'indoor-dojo',
    video: `${base}.mp4`,
    poster: `${base}.webp`,
  };
}

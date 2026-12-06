// Each dojo render matches the timing of a specific source clip. The greeting
// opens and settles into the dojo stance. A newer import plays as delivered.
const dojoSources = Object.freeze({
  'standing_stance/fighter-side': 'b7d02838021e4ed8c6197c42be5a4a192c69804a4060ff0ca0622b5d81d851e3',
  'standing_stance/fighter-front': '2c2c4222d8401aae61cb808f387d5bff222a63f729a22b85e910ee557416d248',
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

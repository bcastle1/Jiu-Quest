// Each dojo render matches the timing of a specific source clip. The greeting
// opens and settles into the dojo stance. A newer import plays as delivered.
const dojoSources = Object.freeze({
  'standing_stance/fighter-side': '25598fc125a3524cfae8c98827e9866b8f43b4ac62890a4a3c16b939d40b851c',
  'standing_stance/fighter-front': '9737fa71cefc39c397e2ed4883ee5d90c8c78d3dc7aa7c2cfc4f9eaf74922864',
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

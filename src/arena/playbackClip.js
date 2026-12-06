// Each dojo render uses the timing and poses of one particular source clip.
// A newer import should play as delivered until its dojo render is ready.
const dojoSources = Object.freeze({
  'standing_stance/fighter-side': '3cd59069d4fb5864bd513ba9bb2866db4b5b3ea9a64778f0a2491aa55f6d8838',
  'standing_stance/fighter-front': '4e5b43724bc6eae2bd6041e0b1b6581b739a595056ea2a181284a99ed366f1dd',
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

// The fitted Creator artwork and personalized standing media share a release fingerprint.
export const STANDING_MEDIA_DIRECTORIES = [
  '/assets/unreal-athlete/feminine/',
  '/assets/unreal-athlete/standing-beards/',
  '/assets/unreal-positions/standing/',
  '/assets/unreal-positions/standing-front/',
  '/assets/stance-motion/',
  '/assets/unreal-clips/standing_stance/',
  '/assets/unreal-clips/stance_boxing/',
  '/assets/unreal-clips/stance_capoeira/',
  '/assets/unreal-clips/stance_karate/',
  '/assets/unreal-clips/stance_muay_thai/',
  '/assets/unreal-clips/stance_sambo/',
  '/assets/unreal-clips/stance_sumo/',
  '/assets/unreal-clips/match_greeting/',
  '/assets/arena/dojo/standing_stance/',
  '/assets/arena/dojo/match_greeting/',
];

const version = typeof __JQ_STANDING_MEDIA_VERSION__ === 'string' ? __JQ_STANDING_MEDIA_VERSION__ : '';

// The manifests keep logical disk paths. Only browser requests carry the content version.
export function standingMediaUrl(path) {
  if (!version || !STANDING_MEDIA_DIRECTORIES.some((directory) => path?.startsWith(directory))) return path;
  return path + '?v=' + version;
}

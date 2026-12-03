import { unrealClipViews } from './techniqueClips.js';
import filmMedia from './straightArmLockFilm.json' with { type: 'json' };

export const STRAIGHT_ARM_LOCK_CLIP_ID = 'straight_armlock_mount';

// Both takes use Rotoedge’s paired motion. The winning athlete wears white in
// the fighter take and navy in the opponent take. The publisher gives each
// video and its first-frame poster a content-addressed URL.
const films = filmMedia.map((media) => Object.freeze({
  ...media,
  moveId: STRAIGHT_ARM_LOCK_CLIP_ID,
  kind: 'film',
  camera: 'film',
  loops: false,
  video: `/assets/unreal-films/straight-armlock/${media.performerSide}-${media.sha256.slice(0, 12)}.mp4`,
  poster: `/assets/unreal-films/straight-armlock/${media.performerSide}-${media.posterSha256.slice(0, 12)}.webp`,
}));

// Only the film is eligible for this technique, including when it cannot play:
// the stage then hands over to the position picture, never to another clip.
export function gameplayClipViews(moveId, performerSide = 'fighter') {
  if (moveId === STRAIGHT_ARM_LOCK_CLIP_ID) {
    return films.filter((clip) => clip.performerSide === performerSide);
  }
  return unrealClipViews(moveId, performerSide);
}

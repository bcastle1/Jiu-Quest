import { unrealClipViews } from './techniqueClips.js';
import filmMedia from './straightArmLockFilm.json' with { type: 'json' };

export const STRAIGHT_ARM_LOCK_CLIP_ID = 'straight_armlock_mount';

// The Straight Arm Lock is shown as one film of the whole technique: nine
// seconds from the mount to the finish, animated in Maya and rendered in
// Unreal. It is one directed shot with a cut, not the side and front views of a
// render-pack clip, so it has its own list. Each winner has its own take; the
// rival's is the same film with the two gi colours exchanged. Both files are
// named by the start of their SHA-256, so a revised film has a new address.
// tools/publish_straight_arm_lock_film.mjs writes the list and the files.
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

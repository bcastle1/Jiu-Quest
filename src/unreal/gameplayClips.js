import { unrealClipViews } from './techniqueClips.js';
import outcomeMedia from './straightArmLockOutcome.json' with { type: 'json' };

export const STRAIGHT_ARM_LOCK_CLIP_ID = 'straight_armlock_mount';

const outcomes = outcomeMedia.map((media) => Object.freeze({
  ...media,
  moveId: STRAIGHT_ARM_LOCK_CLIP_ID,
  kind: 'outcome',
  camera: 'wide',
  loops: false,
  video: `/assets/unreal-outcomes/straight-armlock/${media.performerSide}-wide.mp4`,
  poster: `/assets/unreal-outcomes/straight-armlock/${media.performerSide}-wide.webp`,
}));

// The match finish has one wide shot for each winner. Only these shots are
// eligible for this entry, including when a video cannot play.
export function gameplayClipViews(moveId, performerSide = 'fighter') {
  if (moveId === STRAIGHT_ARM_LOCK_CLIP_ID) {
    return outcomes.filter((clip) => clip.performerSide === performerSide);
  }
  return unrealClipViews(moveId, performerSide);
}

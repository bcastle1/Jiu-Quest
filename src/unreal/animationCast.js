import tones from './animationSkinColors.json' with { type: 'json' };
import { athleteFace } from './athleteHeadOptions.js';
import { usesUnrealAthlete } from './athlete.js';

export function selectedAnimationFace(fighter) {
  return usesUnrealAthlete(fighter) ? athleteFace(fighter.athleteFace).id : null;
}

const version = typeof __JQ_ANIMATION_CAST_VERSION__ === 'string' ? __JQ_ANIMATION_CAST_VERSION__ : '';

export function animationMediaUrl(url) {
  return version ? url + '?v=' + version : url;
}

export function animationSkinTone(face) {
  return Object.hasOwn(tones,face) ? tones[face] : null;
}

// The player's place in the paired model follows the game role, including when receiving.
export function animationCastPath(face, performerSide) {
  if (!face || athleteFace(face).id !== face) return null;
  return '/assets/animation-cast/' + (version ? version + '/' : '') + face + '/' + (performerSide === 'opponent' ? 'other' : 'lead');
}

import tones from './animationSkinColors.json' with { type: 'json' };
import { athleteFace } from './athleteHeadOptions.js';
import { usesUnrealAthlete } from './athlete.js';
import { hasFeminineBody } from './athleteBody.js';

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

// The same directory names are used by the static builder and both 3D players.
export function animationCastVariant(face, playerRole, fitRival, facialHair = false) {
  if (!face && !fitRival && !facialHair) return null;
  if (face && athleteFace(face).id !== face) return null;
  return (face || 'classic') + '/' + playerRole + (fitRival ? '-fitted-rival' : '');
}

export function animationCastPath(face, performerSide, rivalFace, facialHair = false) {
  const role = performerSide === 'opponent' ? 'other' : 'lead';
  const variant = animationCastVariant(face, role, hasFeminineBody(rivalFace), facialHair);
  return variant && '/assets/animation-cast/' + (version ? version + '/' : '') + variant;
}

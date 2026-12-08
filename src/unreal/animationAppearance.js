import { animationSkinTone, selectedAnimationFace } from './animationCast.js';
import { renderedAthleteSkinTone } from './athleteSkin.js';
import { classicStandIn } from './athleteStandIn.js';

export function unityCastAppearance(fighter, hasCastHead) {
  const standIn = classicStandIn(fighter);
  const face = selectedAnimationFace(fighter);
  if (!face) return standIn;
  const tone = renderedAthleteSkinTone(fighter) || (hasCastHead && animationSkinTone(face));
  return tone ? {...standIn,skinTone:tone} : standIn;
}

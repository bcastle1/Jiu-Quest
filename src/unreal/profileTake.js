import { athleteHeadPicture } from './athleteHeads.js';
import { selectedAthleteSkinTone } from './athleteSkin.js';
import { selectedFacialHair } from './facialHair.js';

// The level ring has a camera every 5 degrees. The four other rings use 15.
export function capturedCamera(tilt) {
  const degrees = tilt * 180 / Math.PI;
  const pitch = degrees < -4 ? -8 : Math.min(30, Math.max(0, Math.round(degrees / 10)) * 10);
  return { pitch, step: pitch ? 15 : 5 };
}

// This take has a fixed wardrobe and rank. Any other selection uses the customizable mesh.
export function matchesProfileTake(fighter, rank) {
  return fighter?.look === 'unreal' && fighter.athleteFace === 'cameron'
    && athleteHeadPicture(fighter).key === 'cameron/360-waves/brown'
    && selectedFacialHair(fighter) === 'stubble'
    && selectedAthleteSkinTone(fighter) === '#d99b71'
    && fighter.emblem === 'phoenix'
    && fighter.giTop?.toLowerCase() === '#151922' && fighter.giPants?.toLowerCase() === '#151922'
    && rank?.belt === 'white' && rank.stripes === 2;
}

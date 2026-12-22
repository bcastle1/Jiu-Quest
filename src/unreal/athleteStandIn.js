// The player's athlete where the Unreal athlete cannot be shown.
//
// Classic position art and the Unity bridge use a palette and named haircuts.
// Translate the saved Unreal look for those renderers, including any explicit
// skin tone. The fighter keeps its Classic settings for switching looks.
import { usesUnrealAthlete } from './athlete.js';
import { selectedAthleteSkinTone } from './athleteSkin.js';
import { selectedFacialHair } from './facialHair.js';
import { hasFeminineBody } from './athleteBody.js';
import { athleteFace, athleteHeadOf, hasRenderedHair, usesPresetHair } from './athleteHeadOptions.js';

// Both faces are men; the skin tones are the nearest swatches of the classic palette.
const FACE = Object.freeze({
  original: Object.freeze({ gender: 'boy', skinTone: '#d99b71' }),
  dean: Object.freeze({ gender: 'boy', skinTone: '#a86b4d' }),
});

// The nearest classic hairstyle (customizationOptions.hairStyles in src/storage.js).
// The classic list has two short cuts for three here: the two buzz cuts share
// the crew cut, and the short coily cut, a little longer on top, is the short
// fade. (The classic curly style is a tall head of curls, not a short cut.)
const HAIR_STYLE = Object.freeze({
  fringe: 'wave cut',
  'skin-fade': 'crew cut',
  'coily-fade': 'short fade',
  'coil-buzz': 'crew cut',
  shaved: 'bald',
  'curly-fade': 'short fade',
  'swept-up': 'slicked back',
  'afro-fade': 'curly guard',
  'curly-bob': 'curly guard',
  'brush-cut': 'crew cut',
  'layered-bob': 'long hair',
  'messy-bob': 'long hair',
  'updo-buns': 'storm tail',
  'twisted-braids': 'braided top',
  'short-casual': 'wave cut',
  'straight-bangs': 'long hair',
  '360-waves': 'wave cut',
  'braided-updo': 'braided top',
});

// The same four colors in the classic hair palette.
const HAIR_COLOR = Object.freeze({ black: '#11131c', brown: '#3b251b', blond: '#d7c09a', grey: '#6b6f86' });

// Nearest classic swatches for the original color of the donor artwork.
const GROOM_COLOR = Object.freeze({
  'swept-up': HAIR_COLOR.blond, 'brush-cut': '#8a5b2d', 'braided-updo': '#8a5b2d',
  'layered-bob': HAIR_COLOR.brown, 'straight-bangs': HAIR_COLOR.brown, 'twisted-braids': HAIR_COLOR.brown,
  'coil-buzz': HAIR_COLOR.brown, 'curly-bob': HAIR_COLOR.brown, 'updo-buns': HAIR_COLOR.brown,
});

function originalGroomColor(head) {
  if (FACE[head.face] && hasRenderedHair(head.hair)) return HAIR_COLOR.black;
  if (head.face === 'walter' && head.hair === 'layered-bob') return HAIR_COLOR.grey;
  if (head.face === 'omari' && head.hair === 'curly-fade') return HAIR_COLOR.brown;
  return GROOM_COLOR[head.hair] ?? HAIR_COLOR.black;
}

// Keep the patchless stand-in for the original engine bridge.
const EMBLEM = 'none';

export const ATHLETE_STAND_IN = Object.freeze({ face: FACE, hairStyle: HAIR_STYLE, hairColor: HAIR_COLOR, emblem: EMBLEM });

// The classic appearance that stands for the head of one fighter.
export function standInAppearance(fighter) {
  const head = athleteHeadOf(fighter);
  const tone = selectedAthleteSkinTone(fighter);
  const face = { ...FACE[head.face] };
  if (hasFeminineBody(head.face)) face.gender = 'girl';
  else if (fighter?.gender === 'girl' && selectedFacialHair(fighter)) face.gender = 'boy';
  if (tone) face.skinTone = tone;
  if (!FACE[head.face] && fighter?.athleteHairStyled !== true) return { ...face, emblem: EMBLEM };
  const hairColor = HAIR_COLOR[head.hairColor] ?? originalGroomColor(head);
  return { ...face, hairStyle: HAIR_STYLE[head.hair], hairColor, emblem: EMBLEM };
}

// The fighter as the classic pictures and the Unity scene should draw it. A
// fighter or rival with the Classic look comes back as it is (the same object).
export function classicStandIn(fighter) {
  return usesUnrealAthlete(fighter) ? { ...fighter, ...standInAppearance(fighter) } : fighter;
}

// The position paintings can wear patches. A preset's own haircut takes
// precedence over unrelated Classic settings kept in an older save.
export function illustratedStandIn(fighter) {
  if (!usesUnrealAthlete(fighter)) return fighter;
  const styled = usesPresetHair(fighter) ? {
    ...fighter, athleteHairStyled: true,
    athleteHair: athleteFace(fighter.athleteFace).nativeHair, athleteHairColor: 'groom',
  } : fighter;
  return { ...fighter, ...standInAppearance(styled), emblem: fighter.emblem ?? 'none' };
}

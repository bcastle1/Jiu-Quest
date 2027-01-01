import { athleteHeadPicture, usesOriginalPresetRender } from './athleteHeads.js';
import { selectedAthleteSkinTone } from './athleteSkin.js';
import { selectedFacialHair } from './facialHair.js';
import { athleteFace, athleteHeadOf, hasRenderedHair } from './athleteHeadOptions.js';
import { emblemAssets, unrealAthleteColors } from './athlete.js';
import { clampStripes } from '../beltProgress.js';
import { beltColors } from '../data/curriculum.js';
import nativeTakes from './profileNative.json' with { type: 'json' };

// The level ring has a camera every 5 degrees. The four other rings use 15.
export function capturedCamera(tilt) {
  const degrees = tilt * 180 / Math.PI;
  const pitch = degrees < -4 ? -8 : Math.min(30, Math.max(0, Math.round(degrees / 10)) * 10);
  return { pitch, step: pitch ? 15 : 5 };
}

// The face, hair and beard sheets each cover twelve consecutive cameras.
export function sheetFor(pitch, angle) {
  const step = pitch ? 15 : 5;
  const index = angle / step;
  const start = Math.floor(index / 12) * 12;
  return {
    name: pitch + '-' + String(start * step).padStart(3, '0'),
    column: index % 4,
    row: Math.floor((index - start) / 4),
  };
}

function matchesCapturedHead(fighter) {
  return fighter?.look === 'unreal' && fighter.athleteFace === 'cameron'
    && athleteHeadPicture(fighter).key === 'cameron/360-waves/brown'
    && selectedFacialHair(fighter) === 'stubble'
    && selectedAthleteSkinTone(fighter) === '#d99b71';
}

// This finished take can skip compositing. Other looks use separate studio passes.
export function matchesProfileTake(fighter, rank) {
  return matchesCapturedHead(fighter) && fighter.emblem === 'phoenix'
    && fighter.giTop?.toLowerCase() === '#151922' && fighter.giPants?.toLowerCase() === '#151922'
    && rank?.belt === 'white' && rank.stripes === 2;
}

// A preset can have a beard of its own. An explicit clean shave must use the
// clean plate, even if it has the same haircut and color as the preset.
const authoredBeards = new Set(['mateo', 'omari', 'orlando', 'trey', 'victor', 'walter', 'aoi', 'bruce', 'isaiah', 'kelvin']);

// A studio take contains both the hair and any beard in the portrait.
// The preset key alone doesn't include explicit facial hair changes.
function nativeTake(fighter, head, selected) {
  const key = athleteHeadPicture(fighter).key;
  const legacy = head.face === 'original' || head.face === 'dean';
  if (legacy) {
    if (selected && selected !== head.beard) return null;
  } else if (selected && (selected !== 'none' || authoredBeards.has(head.face))) {
    return null;
  }
  return Object.hasOwn(nativeTakes, key) ? nativeTakes[key] : null;
}

export function studioLook(fighter, rank) {
  const selected = selectedFacialHair(fighter);
  const head = athleteHeadOf(fighter);
  const id = head.face;
  const native = usesOriginalPresetRender(fighter, athleteFace(id), head);
  const original = id === 'original' || id === 'dean';
  const beard = selected ?? (original ? head.beard : 'none');
  const shade = head.hairColor === 'groom' ? 'black' : head.hairColor;
  // With a different beard, start from the clean capture of the same cut
  // and dye. Omari's preset has its own fade, distinct from the shared cut.
  const baseTake = original && hasRenderedHair(head.hair) && head.hair !== 'shaved'
    ? nativeTakes[[id, head.hair, shade, 'none'].join('/')] : null;
  const hair = native ? (id === 'omari' ? 'omari-fade' : athleteFace(id).nativeHair) : head.hair;
  const colors = unrealAthleteColors(fighter, beltColors[rank?.belt]);
  const emblem = fighter.emblem ?? 'lion';
  return {
    id,
    face: !selected && authoredBeards.has(id) ? id + '-authored' : id,
    hair,
    baseTake,
    // Only the original stubble was tinted along with the scalp hair.
    beard: original && beard === 'stubble' && shade !== 'black' ? 'stubble-' + shade : beard,
    color: native || head.hairColor === 'groom' || baseTake ? null : shade,
    skin: selectedAthleteSkinTone(fighter),
    capturedHead: matchesCapturedHead(fighter),
    nativeTake: nativeTake(fighter, head, selected),
    emblem: Object.hasOwn(emblemAssets, emblem) ? emblem : 'none',
    stripes: clampStripes(rank?.stripes),
    ...colors,
  };
}

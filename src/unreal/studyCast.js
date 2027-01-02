import { beltColors } from '../data/curriculum.js';
import { clampStripes } from '../beltProgress.js';
import { customizationOptions, getBeltStatus, savedAthleteAppearance } from '../storage.js';
import { animationSkinTone } from './animationCast.js';
import { safeHexColor } from './athlete.js';
import { hasFeminineBody } from './athleteBody.js';
import { ATHLETE_HAIR_COLORS, athleteFace, athleteHeadOf, usesPresetHair } from './athleteHeadOptions.js';
import { renderedAthleteSkinTone } from './athleteSkin.js';
import { standInAppearance } from './athleteStandIn.js';
import { selectedFacialHair } from './facialHair.js';

// The standalone viewer has no roster on its first visit.
const pilot = {
  fighter: { look: 'unreal', athleteFace: 'original', belt: 'black', emblem: 'lion', giTop: '#f8fbff', giPants: '#f8fbff' },
  opponent: { look: 'unreal', athleteFace: 'tuya', belt: 'purple', emblem: 'phoenix', giTop: '#112a58', giPants: '#112a58' },
};

function studyHead(fighter) {
  // The standalone viewer can receive a roster from before the profile upgrade.
  if (fighter.look !== 'unreal') fighter = savedAthleteAppearance(fighter);
  const head = athleteHeadOf(fighter);
  const face = athleteFace(head.face);
  const native = usesPresetHair(fighter);
  const hair = native ? face.nativeHair : head.hair;
  // Original groom colours use the same donor palette as the other players.
  const hairColor = native || head.hairColor === 'groom'
    ? standInAppearance({ ...fighter, athleteHairStyled: true, athleteHair: hair, athleteHairColor: 'groom' }).hairColor
    : ATHLETE_HAIR_COLORS.find(color => color.id === head.hairColor)?.swatch;
  // Only faces with fitted facial-hair geometry can carry a beard. The old
  // Standard and Dean controls saved stubble in athleteBeard.
  const beard = hasFeminineBody(face.id) ? 'none'
    : selectedFacialHair(fighter) ?? (face.nativeHair ? 'none' : head.beard);
  return { face: face.id, hair, beard, hairColor, skin: renderedAthleteSkinTone(fighter) };
}

const hex = (color, fallback) => safeHexColor(color, fallback).slice(1);

// Keep the identity and its rank together when the performer changes. A
// celebration may deliberately show an earlier award from the same rep.
export function studyRank(athlete, side = 'fighter', displayRank) {
  const person = athlete ?? pilot[side];
  const earned = side === 'fighter' && person.progress ? getBeltStatus(person) : person;
  const belt = displayRank?.belt ?? earned.belt;
  return {
    belt: Object.hasOwn(beltColors, belt) ? belt : 'white',
    stripes: clampStripes(displayRank?.stripes ?? earned.stripes),
  };
}

// Only catalog ids, colours and the stripe count cross into the viewer.
export function studyLook(fighter, side = 'fighter', displayRank) {
  const defaults = side === 'opponent' ? pilot.opponent : pilot.fighter;
  const athlete = fighter ?? defaults;
  const { face, hair, beard, skin, hairColor } = studyHead(athlete);
  const baseSkin = animationSkinTone(face);
  const emblem = athlete.emblem ?? defaults.emblem;
  const patch = customizationOptions.emblems.includes(emblem) ? emblem : 'none';
  const rank = studyRank(athlete, side, displayRank);
  return [
    face, hair, beard, patch, hex(beltColors[rank.belt]), rank.stripes,
    hex(skin, baseSkin), hex(hairColor, '#17151a'),
    hex(athlete.giTop, defaults.giTop), hex(athlete.giPants, defaults.giPants),
    hex(baseSkin),
  ].join('.');
}

// The motion player assigns the winner's role to one of these two athletes.
export function studyPair(fighter, opponent, fighterBelt, opponentBelt) {
  return [studyLook(fighter, 'fighter', fighterBelt), studyLook(opponent, 'opponent', opponentBelt)];
}

// Native and shaved plates can share a wardrobe code. Keep the Profile
// choices separate from the standalone viewer's fixed eleven fields.
export function studyProfiles(fighter, opponent) {
  return [fighter ?? pilot.fighter, opponent ?? pilot.opponent].map(savedAthleteAppearance);
}

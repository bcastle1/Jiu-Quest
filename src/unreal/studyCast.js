import { beltColors } from '../data/curriculum.js';
import { customizationOptions, getBeltStatus } from '../storage.js';
import { animationSkinTone } from './animationCast.js';
import { safeHexColor } from './athlete.js';
import { hasFeminineBody } from './athleteBody.js';
import { ATHLETE_HAIR_COLORS, athleteFace, athleteHeadOf, usesPresetHair } from './athleteHeadOptions.js';
import { renderedAthleteSkinTone, studioSkinTone } from './athleteSkin.js';
import { standInAppearance } from './athleteStandIn.js';
import { classicFacialHair, selectedFacialHair } from './facialHair.js';

// The standalone viewer has no roster on its first visit.
const pilot = {
  fighter: { look: 'unreal', athleteFace: 'original', belt: 'black', emblem: 'lion', giTop: '#f8fbff', giPants: '#f8fbff' },
  opponent: { look: 'unreal', athleteFace: 'tuya', belt: 'purple', emblem: 'phoenix', giTop: '#112a58', giPants: '#112a58' },
};

// Classic saves specify a silhouette and a haircut. Use the closest 3D groom.
const classicCuts = new Map([
  ['shadow spikes', 'fringe'], ['short fade', 'coily-fade'], ['braided top', 'twisted-braids'],
  ['curly guard', 'afro-fade'], ['wave cut', '360-waves'], ['storm tail', 'braided-updo'],
  ['bald', 'shaved'], ['crew cut', 'skin-fade'], ['mohawk', 'swept-up'],
  ['long hair', 'layered-bob'], ['slicked back', 'swept-up'],
]);

function studyHead(fighter) {
  if (fighter.look === 'classic' || (!fighter.look && !fighter.athleteFace)) {
    return {
      face: fighter.gender === 'girl' ? 'tuya' : 'original',
      hair: classicCuts.get(fighter.hairStyle) ?? 'fringe',
      beard: classicFacialHair(fighter) ?? 'none',
      skin: studioSkinTone(fighter.skinTone),
      hairColor: fighter.hairColor,
    };
  }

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

// Only catalog ids, colours and the stripe count cross into the viewer.
export function studyLook(fighter, side = 'fighter') {
  const defaults = side === 'opponent' ? pilot.opponent : pilot.fighter;
  const athlete = fighter ?? defaults;
  const { face, hair, beard, skin, hairColor } = studyHead(athlete);
  const baseSkin = animationSkinTone(face);
  const emblem = athlete.emblem ?? defaults.emblem;
  const patch = customizationOptions.emblems.includes(emblem) ? emblem : 'none';
  const rank = side === 'fighter' && athlete.progress ? getBeltStatus(athlete) : athlete;
  const belt = Object.hasOwn(beltColors, rank.belt) ? beltColors[rank.belt] : beltColors.white;
  const stripes = Number.isFinite(rank.stripes) ? Math.max(0, Math.min(4, Math.trunc(rank.stripes))) : 0;
  return [
    face, hair, beard, patch, hex(belt), stripes,
    hex(skin, baseSkin), hex(hairColor, '#17151a'),
    hex(athlete.giTop, defaults.giTop), hex(athlete.giPants, defaults.giPants),
    hex(baseSkin),
  ].join('.');
}

// The motion player assigns the winner's role to one of these two athletes.
export function studyPair(fighter, opponent) {
  return [studyLook(fighter, 'fighter'), studyLook(opponent, 'opponent')];
}

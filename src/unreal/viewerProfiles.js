import { ATHLETE_HAIR_COLORS, athleteFace, athleteHeadOf, usesPresetHair } from './athleteHeadOptions.js';
import { selectedFacialHair } from './facialHair.js';
import { selectedAthleteSkinTone, skinTones } from './athleteSkin.js';

// The engine's eleven wardrobe fields resolve colours to pigment and don't
// distinguish a preset beard from an explicit shave. Send only the missing
// Profile choices, in roster order, in the same browser-local fragment.
export function viewerFragment(pair, profiles) {
  const heads = profiles.map(person => {
    const head = athleteHeadOf(person);
    return [
      usesPresetHair(person) ? 'preset' : head.hairColor, head.beard,
      selectedFacialHair(person) ?? 'native', selectedAthleteSkinTone(person)?.slice(1) ?? 'native',
    ].join('.');
  });
  return '#cast=' + pair.join('~') + '&heads=' + heads.join('~');
}

function readProfile(look, extra) {
  const [id, hair, beard, , , , skin, dye, , , base] = look.split('.');
  const face = athleteFace(id);
  if (face.id !== id) return null;
  // Older links carry just the mesh and its resolved colour swatches.
  const oldColor = ATHLETE_HAIR_COLORS.find(item => item.swatch === '#' + dye)?.id;
  const oldTone = Object.keys(skinTones).find(key => skinTones[key].pigment === '#' + skin);
  const defaults = [
    oldColor ?? (face.nativeHair === hair ? 'preset' : 'groom'),
    beard === 'stubble' ? 'stubble' : 'none', beard === 'none' ? 'native' : beard,
    skin === base ? 'native' : oldTone?.slice(1) ?? skin,
  ];
  const fields = extra?.split('.');
  const [color, layer, style, tone] = fields?.length === 4 ? fields : defaults;
  const person = {
    look: 'unreal', athleteFace: id, athleteHair: hair,
    athleteHairStyled: color !== 'preset', athleteHairColor: color === 'preset' ? 'groom' : color,
    athleteBeard: layer, athleteFacialHair: style, athleteSkinTone: '#' + tone,
  };
  const head = athleteHeadOf(person);
  if ((usesPresetHair(person) ? face.nativeHair : head.hair) !== hair) return null;
  return {
    ...person, athleteHairColor: head.hairColor, athleteBeard: head.beard,
    athleteFacialHair: selectedFacialHair(person), athleteSkinTone: selectedAthleteSkinTone(person),
  };
}

export function viewerProfiles(pair, hash) {
  // A direct visit has the same Standard and Tuya models as DefaultCast.
  if (!pair) return ['original', 'tuya'].map(athleteFace => ({ look: 'unreal', athleteFace }));
  const extra = new URLSearchParams(hash.slice(1)).get('heads');
  const heads = extra && extra.length <= 128 ? extra.split('~') : [];
  return pair.map((look, side) => readProfile(look, heads.length === 2 ? heads[side] : null));
}

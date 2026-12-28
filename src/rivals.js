import { savedAthleteAppearance } from './athleteAppearance.js';
import { MAX_STRIPES } from './beltProgress.js';
import { minRivalDifficulty, maxRivalDifficulty } from './rivalDifficulty.js';
import { customizationOptions as choices } from './customizationOptions.js';
import { BELTS } from './data/curriculum.js';
import { defaultNameFilter } from './nameModeration.js';
import { safeHexColor } from './unreal/athlete.js';
import { ATHLETE_BEARDS, ATHLETE_FACES, ATHLETE_HAIRS, ATHLETE_HAIR_COLORS } from './unreal/athleteHeadOptions.js';
import { FACIAL_HAIR_STYLES } from './unreal/facialHair.js';

export const maxRivals = 100;
export const maxRivalNameLength = 100;

const known = (options, value) => options.some(option => option.id === value);
const inRange = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

// Older devices may have only the classic appearance fields. Validate
// supplied choices before applying the roster's normal head migration.
function validAppearance(npc) {
  return (npc.look === undefined || npc.look === 'classic' || npc.look === 'unreal')
    && (npc.athleteFace === undefined || known(ATHLETE_FACES, npc.athleteFace))
    && (npc.athleteHair === undefined || known(ATHLETE_HAIRS, npc.athleteHair))
    && (npc.athleteHairColor === undefined || npc.athleteHairColor === 'groom' || known(ATHLETE_HAIR_COLORS, npc.athleteHairColor))
    && (npc.athleteHairStyled === undefined || typeof npc.athleteHairStyled === 'boolean')
    && (npc.athleteBeard === undefined || known(ATHLETE_BEARDS, npc.athleteBeard))
    && (npc.athleteFacialHair == null || known(FACIAL_HAIR_STYLES, npc.athleteFacialHair))
    && (npc.athleteSkinTone == null || safeHexColor(npc.athleteSkinTone, null) !== null);
}

// Use the same public fields at both ends of the settings API. Never copy a
// whole local record, which can carry account, progress or session fields.
export function normalizeRivals(rivals, filter = defaultNameFilter) {
  if (!Array.isArray(rivals) || !inRange(rivals.length, 1, maxRivals)) return null;
  const ids = new Set();
  const result = [];
  for (const npc of rivals) {
    if (!npc || typeof npc !== 'object' || Array.isArray(npc) || npc.promotionGuest) return null;
    const { id, country, belt, stripes, difficulty, stance, aura, emblem, gender, hairStyle } = npc;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id)
        || /^promotion-/i.test(id) || id === 'prototype' || Object.hasOwn(Object.prototype, id) || ids.has(id)) return null;
    ids.add(id);
    if (typeof npc.name !== 'string' || npc.name.length > maxRivalNameLength
        || /[<>@\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|:\/\//u.test(npc.name)) return null;
    const name = npc.name.trim();
    if (!name || filter.safeFighterName(name) !== name) return null;
    if (!BELTS.includes(belt) || !inRange(stripes, 0, MAX_STRIPES) || !inRange(difficulty, minRivalDifficulty, maxRivalDifficulty)
        || !choices.countries.includes(country) || !choices.stances.includes(stance)
        || !choices.auras.includes(aura) || !choices.emblems.includes(emblem)
        || !choices.genders.includes(gender) || !choices.hairStyles.includes(hairStyle)) return null;
    const skinTone = safeHexColor(npc.skinTone, null);
    const hairColor = safeHexColor(npc.hairColor, null);
    const giTop = safeHexColor(npc.giTop, null);
    const giPants = safeHexColor(npc.giPants, null);
    if (!skinTone || !hairColor || !giTop || !giPants || !validAppearance(npc)) return null;
    result.push({
      id, name, country, belt, stripes, difficulty, skinTone, hairColor, hairStyle, gender,
      giTop, giPants, stance, aura, emblem, ...savedAthleteAppearance(npc),
    });
  }
  return result;
}

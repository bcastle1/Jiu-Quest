import { athleteHeadFields } from "./unreal/athleteHeadOptions.js";
import { selectedAthleteSkinTone, skinTones } from "./unreal/athleteSkin.js";
import { FACIAL_HAIR_STYLES, classicFacialHair } from "./unreal/facialHair.js";

export const palette = {
  skin: Object.keys(skinTones),
  hair: ["#11131c", "#3b251b", "#8a5b2d", "#d7c09a", "#6b6f86", "#f8f4ea"],
  gi: ["#f8fbff", "#112a58", "#151922", "#7f8794", "#b61f2b", "#7d52ff", "#1d7d68"],
};

export const gusAppearance = {
  look: "unreal",
  athleteFace: "dean",
  athleteHair: "curly-fade",
  athleteHairStyled: true,
  athleteHairColor: "brown",
  athleteFacialHair: "stubble",
  athleteSkinTone: "#a86b4d",
};

// Classic saves specify a silhouette and a haircut. Use the closest 3D groom.
const classicCuts = new Map([
  ['shadow spikes', 'fringe'], ['short fade', 'coily-fade'], ['braided top', 'twisted-braids'],
  ['curly guard', 'afro-fade'], ['wave cut', '360-waves'], ['storm tail', 'braided-updo'],
  ['bald', 'shaved'], ['crew cut', 'skin-fade'], ['mohawk', 'swept-up'],
  ['long hair', 'layered-bob'], ['slicked back', 'swept-up'],
]);

const classicColors = new Map([
  ["#11131c", "black"], ["#3b251b", "brown"], ["#8a5b2d", "brown"],
  ["#d7c09a", "blond"], ["#6b6f86", "grey"], ["#f8f4ea", "grey"],
]);

function upgradeClassicAppearance(fighter) {
  const female = fighter.gender === "girl";
  const hair = classicCuts.get(fighter.hairStyle);
  const skin = selectedAthleteSkinTone({ athleteSkinTone: fighter.skinTone });
  return {
    athleteFace: female ? "tuya" : "original",
    athleteHair: hair,
    athleteHairStyled: Boolean(hair || fighter.hairColor),
    athleteHairColor: classicColors.get(typeof fighter.hairColor === "string" ? fighter.hairColor.toLowerCase() : null),
    athleteFacialHair: classicFacialHair(fighter),
    // Preserve Standard's original lighting for the old default.
    athleteSkinTone: !female && skin === palette.skin[1] ? null : skin,
  };
}

export function savedAthleteAppearance(fighter) {
  // Classic records can contain inactive Unreal defaults. Earlier Unreal
  // records without a look flag can already have a custom head.
  const legacy = fighter.look === "classic" || (fighter.look !== "unreal" &&
    !fighter.athleteFace && !fighter.athleteHair && !fighter.athleteHairColor &&
    !fighter.athleteBeard && !fighter.athleteFacialHair && !fighter.athleteSkinTone);
  const appearance = legacy ? upgradeClassicAppearance(fighter) : fighter;
  const facialHair = FACIAL_HAIR_STYLES.find(style => style.id === appearance.athleteFacialHair)?.id ?? null;
  return {
    look: "unreal",
    ...athleteHeadFields(appearance),
    athleteHairStyled: appearance.athleteHairStyled === true,
    athleteSkinTone: selectedAthleteSkinTone(appearance),
    athleteFacialHair: facialHair,
    // Standard and Dean use a native clean or stubble layer beneath the style.
    ...(facialHair && { athleteBeard: facialHair === 'stubble' ? 'stubble' : 'none' }),
  };
}

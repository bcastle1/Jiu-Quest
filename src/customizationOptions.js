import { palette } from "./athleteAppearance.js";

// The game editor and the settings service use the same public choices.
export const customizationOptions = {
  skinTones: palette.skin,
  hairColors: palette.hair,
  giColors: palette.gi,
  genders: ["boy", "girl", "non-binary"],
  hairStyles: ["shadow spikes", "short fade", "braided top", "curly guard", "wave cut", "storm tail", "bald", "crew cut", "mohawk", "long hair", "slicked back"],
  countries: ["United States", "Brazil", "Japan", "Mexico", "Canada", "Philippines", "France", "Nigeria", "United Kingdom"],
  stances: Object.freeze(["wrestling stance", "boxer shell", "karate stance", "muay thai guard", "sambo crouch"]),
  auras: ["void violet", "mat gold", "blue flame", "red surge", "emerald focus"],
  emblems: ["none", "triangle", "lion", "wave", "star", "phoenix", "mountain"],
};

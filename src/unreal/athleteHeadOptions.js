import presetFronts from './athletePresetFronts.json' with { type: 'json' };
import presetStanding from './athletePresetStanding.json' with { type: 'json' };
import { hasFeminineBody } from './athleteBody.js';

// The head choices of the Unreal athlete: face, hairstyle, hair colour and beard.
// The site, the tests and the native layer builder all read the same list.
//
// Standard and Dean have complete native renders for the original five cuts.
// Additional front-view combinations use the same camera and the roster's grooms.

// `base` is the combination a face's base picture shows; every other
// combination of that face is a small picture laid over its head.
export const CUSTOMIZABLE_FACES = Object.freeze([
  Object.freeze({ id: 'original', label: 'Standard', base: Object.freeze({ hair: 'fringe', hairColor: 'black', beard: 'none' }) }),
  Object.freeze({ id: 'dean', label: 'Dean', base: Object.freeze({ hair: 'coil-buzz', hairColor: 'black', beard: 'stubble' }) }),
]);

export const DEFAULT_ATHLETE_HEAD = Object.freeze({ face: 'original', hair: 'fringe', hairColor: 'black', beard: 'none' });

const FEMALE_ONLY_HAIRS = new Set(['braided-updo', 'straight-bangs', 'messy-bob', 'layered-bob', 'curly-bob']);
const hairAllowed = (face, hair) => !FEMALE_ONLY_HAIRS.has(hair) || hasFeminineBody(face);

// The installed MetaHuman presets use their authored hair and facial hair. The separate list
// keeps the native hair/gi layer builder limited to the renders it actually has.
export const PRESET_FACES = Object.freeze([
  ['Mateo', 'fringe'], ['Omari', 'curly-fade'], ['Orlando', 'swept-up'], ['Trey', 'afro-fade'],
  ['Tuya', 'curly-bob'], ['Victor', 'brush-cut'], ['Vivian', 'layered-bob'], ['Walter', 'layered-bob'],
  ['Aera', 'messy-bob'], ['Aoi', 'updo-buns'], ['Cameron', 'twisted-braids'], ['Bruce', 'short-casual'],
  ['Celeste', 'straight-bangs'], ['Etta', 'coil-buzz'], ['Isaiah', '360-waves'],
  ['Jelena', 'braided-updo'], ['Kelvin', 'curly-fade'],
].map(([label, nativeHair]) => {
  const id = label.toLowerCase();
  const prefix = `/assets/unreal-athlete/presets/${id}`;
  const front = presetFronts.includes(id)
    ? Object.freeze({ base: `${prefix}/base.webp`, jacket: `${prefix}/jacket.webp` })
    : null;
  const standing = presetStanding.includes(id) ? `/assets/unreal-positions/standing/presets/${id}` : null;
  // The wider hairstyle crop keeps Aoi's bun in frame. Walter needs the
  // same cut as his profile, since the original portrait has a layered bob.
  const widerCut = hairAllowed(id, nativeHair) ? (id === 'aoi' ? nativeHair : null) : DEFAULT_ATHLETE_HEAD.hair;
  const portrait = widerCut ? `/assets/unreal-athlete/hairstyles/thumbs/${id}/${widerCut}.webp` : `${prefix}.webp`;
  return Object.freeze({ id, label, nativeHair, portrait, front, standing });
}));

export const ATHLETE_FACES = Object.freeze([...CUSTOMIZABLE_FACES, ...PRESET_FACES]);

export const RENDERED_HAIRS = Object.freeze([
  Object.freeze({ id: 'fringe', label: 'Side-swept fringe' }),
  Object.freeze({ id: 'skin-fade', label: 'Buzz cut, skin fade' }),
  Object.freeze({ id: 'coily-fade', label: 'Short coily, low fade' }),
  Object.freeze({ id: 'coil-buzz', label: 'Coil buzz cut' }),
  Object.freeze({ id: 'shaved', label: 'Shaved' }),
]);

export const ATHLETE_HAIRS = Object.freeze([
  ...RENDERED_HAIRS,
  ...[
    ['curly-fade', 'Curly fade'], ['swept-up', 'Swept up'], ['afro-fade', 'Afro fade'],
    ['curly-bob', 'Curly bob'], ['brush-cut', 'Brush cut'], ['layered-bob', 'Layered bob'],
    ['messy-bob', 'Messy bob'], ['updo-buns', 'Double buns'], ['twisted-braids', 'Twisted braids'],
    ['short-casual', 'Short casual cut'], ['straight-bangs', 'Long straight bangs'],
    ['360-waves', '360 waves'], ['braided-updo', 'Braided updo'],
  ].map(([id, label]) => Object.freeze({ id, label })),
]);

export const hasRenderedHair = (id) => RENDERED_HAIRS.some((hair) => hair.id === id);

const SHARED_HAIRS = Object.freeze(ATHLETE_HAIRS.filter(({ id }) => !FEMALE_ONLY_HAIRS.has(id)));
export const athleteHairsForFace = (face) => hasFeminineBody(face) ? ATHLETE_HAIRS : SHARED_HAIRS;

export const canUsePresetHair = (face) => Boolean(face.nativeHair) && hairAllowed(face.id, face.nativeHair);

// Before hairstyles were interchangeable, presets carried unrelated Standard/Dean
// preferences in the same save. Keep their authored look until a player styles it.
export function usesPresetHair(fighter) {
  return fighter?.athleteHairStyled !== true && canUsePresetHair(athleteFace(fighter?.athleteFace));
}

// `swatch` is the colour of the button, not a value the renderer used.
export const ATHLETE_HAIR_COLORS = Object.freeze([
  Object.freeze({ id: 'black', label: 'Black', swatch: '#17151a' }),
  Object.freeze({ id: 'brown', label: 'Brown', swatch: '#4a3122' }),
  Object.freeze({ id: 'blond', label: 'Blond', swatch: '#c9a567' }),
  Object.freeze({ id: 'grey', label: 'Grey', swatch: '#8f9197' }),
]);

export const ATHLETE_BEARDS = Object.freeze([
  Object.freeze({ id: 'none', label: 'Clean-shaven' }),
  Object.freeze({ id: 'stubble', label: 'Stubble' }),
]);

// The fighter fields that hold the choices, in the order of the picture key.
export const ATHLETE_HEAD_FIELDS = Object.freeze({ face: 'athleteFace', hair: 'athleteHair', hairColor: 'athleteHairColor', beard: 'athleteBeard' });

const LISTS = Object.freeze({ face: ATHLETE_FACES, hair: ATHLETE_HAIRS, hairColor: ATHLETE_HAIR_COLORS, beard: ATHLETE_BEARDS });
const known = (part, id) => (part === 'hairColor' && id === 'groom') || LISTS[part].some((option) => option.id === id);

// The head of a fighter (or of anything with the four fields): known ids only,
// each unknown or missing one replaced by the default.
export function athleteHeadOf(fighter) {
  const head = {};
  for (const [part, field] of Object.entries(ATHLETE_HEAD_FIELDS)) {
    head[part] = known(part, fighter?.[field]) ? fighter[field] : DEFAULT_ATHLETE_HEAD[part];
  }
  // An unstyled preset can carry old preferences from another face. Use the
  // default without pinning it as a custom style when the player switches faces.
  const face = athleteFace(head.face);
  if (face.nativeHair && !canUsePresetHair(face) && fighter?.athleteHairStyled !== true) {
    head.hair = DEFAULT_ATHLETE_HEAD.hair;
    head.hairColor = DEFAULT_ATHLETE_HEAD.hairColor;
  } else if (!hairAllowed(head.face, head.hair)) {
    head.hair = DEFAULT_ATHLETE_HEAD.hair;
  }
  return head;
}

// The same as fighter fields, for saving.
export function athleteHeadFields(fighter) {
  const head = athleteHeadOf(fighter);
  return Object.fromEntries(Object.entries(ATHLETE_HEAD_FIELDS).map(([part, field]) => [field, head[part]]));
}

// A shaved head without a beard has no hair to colour: every hair colour is the
// same picture, filed under black.
export function athleteHeadKey(head) {
  if (athleteFace(head.face).portrait) return head.face;
  const nativeBlack = head.hairColor === 'groom' && hasRenderedHair(head.hair);
  const hairColor = nativeBlack || (head.hair === 'shaved' && head.beard === 'none') ? 'black' : head.hairColor;
  return `${head.face}/${head.hair}/${hairColor}/${head.beard}`;
}

export function athleteFace(id) {
  return ATHLETE_FACES.find((face) => face.id === id) ?? ATHLETE_FACES[0];
}

// True when the face's base picture already shows this head.
export function isBaseAthleteHead(head) {
  return athleteHeadKey(head) === athleteHeadKey({ face: head.face, ...athleteFace(head.face).base });
}

// Every picture key, in a fixed order: per face, per hairstyle, per colour, per beard.
export function athleteHeadKeys() {
  const keys = [];
  for (const face of CUSTOMIZABLE_FACES) {
    for (const hair of RENDERED_HAIRS) {
      for (const color of ATHLETE_HAIR_COLORS) {
        for (const beard of ATHLETE_BEARDS) {
          const key = athleteHeadKey({ face: face.id, hair: hair.id, hairColor: color.id, beard: beard.id });
          if (!keys.includes(key)) keys.push(key);
        }
      }
    }
  }
  return keys;
}

export const isDefaultAthleteHead = (head) => athleteHeadKey(head) === athleteHeadKey(DEFAULT_ATHLETE_HEAD);

// The head a player chose for the Unreal athlete (face, hairstyle, hair colour,
// beard), as pictures. The choices are in athleteHeadOptions.js. The pictures
// are written by tools/build_unreal_athlete_heads.mjs, which also writes
// athleteHeads.data.js (where they are and how large) and athleteHeads.pins.js
// (the size and SHA-256 of every file, read by the tests and never by the page).
//
// The original five cuts on Standard and Dean use complete Unreal renders.
// Additional cuts fit the donor groom over a bald render of the selected face.
// The front view combines these layers:
//
//   base    the published base for the first face; for any other face a base
//           picture of its own (another skin also shows on hands, feet and chest)
//   jacket  the gi fitted to the selected body and the neckline of the face
//   head    a small picture laid over the head, when the choice is not the one
//           the face's base shows
//   hair    the fitted groom over the finished gi for interchangeable cuts
//
// The pants and belt are shared within each body shape.
import data from './athleteHeads.data.js';
import { hasFeminineBody } from './athleteBody.js';
import { UNREAL_ATHLETE } from './athlete.js';
import { ATHLETE_FACES, ATHLETE_HAIRS, athleteFace, athleteHeadKey, athleteHeadOf, hasRenderedHair, isBaseAthleteHead, usesPresetHair } from './athleteHeadOptions.js';
import hairSprites from './athleteHairSprites.json' with { type: 'json' };
import hairFit from './athleteHairFit.json' with { type: 'json' };
import scalps from './athleteScalps.json' with { type: 'json' };
import { standingHairSprite } from './standingHairstyles.js';
import { standingMediaUrl } from './standingMedia.js';

export const ATHLETE_HEADS = data;
const PUBLISHED_FACE = ATHLETE_FACES[0].id;
const { athlete, standing } = data;
const fileKey = (key) => key.replaceAll('/', '-');
// A face other than the published one needs a base picture and a jacket layer of its own.
const hasBase = (face) => face === PUBLISHED_FACE || data.baseFaces.includes(face);
// The jacket layer of each place in a standing still.
const JACKET_LAYER = Object.freeze({ lead: 'leadJacket', other: 'otherJacket' });

// Where each picture is published. A head is named by its key, face/hair/colour/beard.
function presetFrontLayers(face, styled) {
  if (hasFeminineBody(face.id)) {
    const root = '/assets/unreal-athlete/feminine';
    const prefix = `${root}/${face.id}/${styled ? 'styled' : 'native'}`;
    return {
      base: standingMediaUrl(`${prefix}-base.webp`),
      jacket: standingMediaUrl(`${prefix}-jacket.webp`),
      pants: standingMediaUrl(`${root}/pants.webp`),
      belt: standingMediaUrl(`${root}/belt.webp`),
    };
  }
  if (!styled) return face.front;
  const prefix = `/assets/unreal-athlete/hair-bases/${face.id}`;
  return { base: `${prefix}/base.webp`, jacket: `${prefix}/jacket.webp` };
}

function frontLayerUrl(id, layer) {
  const face = athleteFace(id);
  if (face.portrait) return presetFrontLayers(face, false)?.[layer] ?? null;
  return face.id === PUBLISHED_FACE ? UNREAL_ATHLETE.layers[layer] : `${athlete.folder}/${layer}-${face.id}.webp`;
}
export const athleteBaseUrl = (face) => frontLayerUrl(face, 'base');
export const athleteJacketUrl = (face) => frontLayerUrl(face, 'jacket');
export const athleteHeadUrl = (key) => `${athlete.folder}/${fileKey(key)}.webp`;

function standingBodyFolder(faceId, cameraArt) {
  return (cameraArt?.folder ?? '/assets/unreal-positions/standing') + (hasFeminineBody(faceId) ? '/feminine' : '');
}

function standingLayerUrl(still, role, id, layer, cameraArt) {
  const face = athleteFace(id);
  if (face.portrait) {
    const registered = still.position === 'standing' || (cameraArt && still.position === 'standing-front');
    if (!registered || !face.standing) return null;
    const folder = cameraArt || hasFeminineBody(face.id) ? `${standingBodyFolder(face.id, cameraArt)}/presets/${face.id}` : face.standing;
    return `${folder}/${role}-${layer}.webp`;
  }
  if (face.id === PUBLISHED_FACE) return still.layers[layer === 'jacket' ? JACKET_LAYER[role] : 'base'];
  const folder = cameraArt ? cameraArt.folder + '/heads' : standing.folder;
  return `${folder}/${role}-${layer}-${face.id}.webp`;
}
export const standingBaseUrl = (still, role, face) => standingLayerUrl(still, role, face, 'base');
export const standingJacketUrl = (still, role, face) => standingLayerUrl(still, role, face, 'jacket');
export const standingHeadUrl = (role, key) => `${standing.folder}/${role}-${fileKey(key)}.webp`;

// The small picture of a face with a hairstyle, for the Fighter Creator's buttons.
export function athleteHeadThumb(face, hair) {
  const option = ATHLETE_FACES.find((entry) => entry.id === face);
  if (!option || !ATHLETE_HAIRS.some((entry) => entry.id === hair)) return null;
  if (option.portrait) return option.portrait;
  return athleteHairThumb(face, hair);
}

export function athleteHairThumb(face, hair) {
  if (!athleteFace(face).portrait && hasRenderedHair(hair)) return `${athlete.folder}/thumb-${face}-${hair}.webp`;
  return `/assets/unreal-athlete/hairstyles/thumbs/${face}/${hair}.webp`;
}

// The registered camera is shared by the bald heads and the donor grooms.
// Fit each sprite between the crown and temples of the selected fighter.
export function fittedHairBox(face, hair) {
  if (hairFit.styles.includes(hair)) return hairFit.box;
  const { sourceFace, box: [x, y, w, h] } = hairSprites[hair];
  const source = scalps[sourceFace], target = scalps[face];
  const sx = target.width / source.width, sy = target.height / source.height;
  const top = target.top + (y - source.top) * sy;
  // A high bun can extend beyond the original camera on a taller skull.
  // Keep its lower hairline anchored while fitting the crown inside the frame.
  return [target.cx + (x - source.cx) * sx, Math.max(0, top), w * sx, h * sy + Math.min(0, top)];
}

export function hairColorUrl(face, hair, color) {
  if (color === 'groom') {
    const stem = hairFit.styles.includes(hair) ? `fitted/${face}/${hair}` : hair;
    return `/assets/unreal-athlete/hairstyles/${stem}.webp`;
  }
  const file = hairFit.styles.includes(hair) ? `${face}/${hair}` : hair;
  return `/assets/unreal-athlete/hairstyles/colors/${file}-${color}.webp`;
}

function fittedHair(head) {
  if (head.hair === 'shaved') return null;
  const url = hairColorUrl(head.face, head.hair, head.hairColor);
  return placed(url, fittedHairBox(head.face, head.hair), athlete.width, athlete.height);
}

// A box in picture pixels as CSS percentages of the picture.
function placed(url, box, width, height) {
  const [left, top, boxWidth, boxHeight] = box;
  return {
    url,
    style: {
      left: `${(left / width) * 100}%`,
      top: `${(top / height) * 100}%`,
      width: `${(boxWidth / width) * 100}%`,
      height: `${(boxHeight / height) * 100}%`,
    },
  };
}

// The athlete as published before a player could choose a head.
export const PUBLISHED_ATHLETE_PICTURE = Object.freeze({ key: null, baseKey: null, base: UNREAL_ATHLETE.layers.base, jacket: UNREAL_ATHLETE.layers.jacket, head: null });

export function usesOriginalPresetRender(fighter, face, head) {
  return usesPresetHair(fighter) || (head.hair === face.nativeHair && head.hairColor === 'groom');
}

// The front-view athlete of one fighter: the base picture, the jacket layer that
// fits its neck and, when the head is not the one that base shows, the picture
// laid over it. `key` names the choice; `baseKey` names the choice the base
// picture shows by itself, which is what stays if the head picture cannot load.
export function athleteHeadPicture(fighter) {
  const head = athleteHeadOf(fighter);
  const face = athleteFace(head.face);
  if (face.front) {
    const fallbackPortrait = { key: face.id, portrait: face.portrait, label: face.label };
    if (!usesOriginalPresetRender(fighter, face, head)) {
      const key = head.hair === 'shaved' ? `${face.id}/shaved` : `${face.id}/${head.hair}/${head.hairColor}`;
      return { key, baseKey: `${face.id}/shaved`, ...presetFrontLayers(face, true),
        head: null, hair: fittedHair(head), fallbackPortrait };
    }
    return {
      key: face.id, baseKey: face.id, ...presetFrontLayers(face, false), head: null,
      fallbackPortrait,
    };
  }
  if (face.portrait) return { key: face.id, portrait: face.portrait, label: face.label };
  // A face without a published base shows the published athlete, never a wrong head.
  if (!hasBase(head.face)) return PUBLISHED_ATHLETE_PICTURE;
  const key = athleteHeadKey(head);
  if (!hasRenderedHair(head.hair)) {
    const bald = athleteHeadKey({ ...head, hair: 'shaved' });
    return {
      key, baseKey: athleteHeadKey({ face: head.face, ...face.base }),
      base: athleteBaseUrl(head.face), jacket: athleteJacketUrl(head.face),
      head: placed(athleteHeadUrl(bald), athlete.headBox, athlete.width, athlete.height),
      hair: fittedHair(head),
    };
  }
  return {
    key,
    baseKey: athleteHeadKey({ face: head.face, ...athleteFace(head.face).base }),
    base: athleteBaseUrl(head.face),
    jacket: athleteJacketUrl(head.face),
    head: isBaseAthleteHead(head) ? null : placed(athleteHeadUrl(key), athlete.headBox, athlete.width, athlete.height),
  };
}

// Each body pass was captured beside the original reference athlete. Select
// the face, collar and haircut for each role independently before combining them.
function standingRole(still, role, fighter, cameraArt) {
  if (fighter?.look === 'classic') return {};
  const head = athleteHeadOf(fighter);
  const face = athleteFace(head.face);
  const picture = {};
  if (face.id !== PUBLISHED_FACE) {
    picture.base = standingLayerUrl(still, role, face.id, 'base', cameraArt);
    if (!picture.base) return {};
    picture.jacket = standingLayerUrl(still, role, face.id, 'jacket', cameraArt);
  }
  if (face.portrait) {
    const folder = standingBodyFolder(face.id, cameraArt);
    if (hasFeminineBody(face.id)) {
      picture.pants = folder + '/' + role + '-pants.webp';
      picture.belt = folder + '/' + role + '-belt.webp';
    }
    if (usesOriginalPresetRender(fighter, face, head)) return picture;
    const prefix = folder + '/hair-bases/' + face.id + '/' + role;
    picture.base = prefix + '-base.webp';
    picture.jacket = prefix + '-jacket.webp';
  } else {
    // The five original cuts have complete, role-specific Unreal head renders.
    // A transferred cut starts from the shaved render of this face and beard.
    const rendered = hasRenderedHair(head.hair);
    const underlay = rendered ? head : { ...head, hair: 'shaved' };
    if (!isBaseAthleteHead(underlay)) {
      const key = athleteHeadKey(underlay);
      const url = cameraArt ? `${cameraArt.folder}/heads/${role}-${fileKey(key)}.webp` : standingHeadUrl(role, key);
      const box = cameraArt?.headBoxes[role] ?? standing[role].headBox;
      picture.head = { role, ...placed(url, box, still.width, still.height) };
    }
    if (rendered) return picture;
  }
  const sprite = standingHairSprite(role, face.id, head.hair, head.hairColor, cameraArt);
  if (sprite) picture.hair = { role, ...placed(sprite.url, sprite.box, still.width, still.height) };
  return picture;
}

export function standingHeadPictures(still, { lead, other }, cameraArt) {
  const left = standingRole(still, 'lead', lead, cameraArt);
  const right = standingRole(still, 'other', other, cameraArt);
  const base = left.base || right.base || still.layers.base;
  const otherBase = left.base && right.base ? right.base : null;
  const layers = {};
  for (const [role, picture] of [['lead', left], ['other', right]]) {
    if (picture.jacket) layers[role + 'Jacket'] = picture.jacket;
    if (picture.pants) layers[role + 'Pants'] = picture.pants;
    if (picture.belt) layers[role + 'Belt'] = picture.belt;
  }
  const heads = [left.head, right.head].filter(Boolean);
  const hairs = [left.hair, right.hair].filter(Boolean);
  const key = [base, otherBase, ...heads.map(part => part.url), ...hairs.map(part => part.url)].filter(Boolean).join('|');
  return { key, base, otherBase, layers, heads, hairs, ...(otherBase && cameraArt?.otherMask ? {otherMask: cameraArt.otherMask} : {}) };
}

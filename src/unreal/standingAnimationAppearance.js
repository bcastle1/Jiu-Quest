import { standingHeadPictures, usesOriginalPresetRender } from './athleteHeads.js';
import { findUnrealPositionStill } from './positionStills.js';
import { athleteFace, athleteHeadOf, hasRenderedHair } from './athleteHeadOptions.js';
import { standingHairSprite } from './standingHairstyles.js';
import { needsStandingFacialHair, standingFacialHair } from './standingFacialHair.js';
import art from './standingAnimationArt.json' with { type: 'json' };

export function standingAnimationAppearance(camera, fighter, opponent) {
  const view = art[camera];
  const still = camera === 'side' ? findUnrealPositionStill('standing') : view?.still;
  if (!still) return null;
  return { still, otherMask: view.otherMask, picture: standingHeadPictures(still, { lead: fighter, other: opponent }, view) };
}

// Alpha masks for transferring this role's selected face, neck, facial hair and
// hairstyle out of the neutral pose and into another stance's camera frame.
export function standingHeadCut(camera, role, fighter) {
  const view = art[camera];
  if (!view) return [];
  const head = fighter?.look === 'unreal' ? athleteHeadOf(fighter)
    : { face: 'original', hair: 'shaved', hairColor: 'black', beard: 'none' };
  const face = athleteFace(head.face);
  const native = face.portrait && usesOriginalPresetRender(fighter, face, head);
  const baseCut = face.portrait ? (native ? 'natural' : 'shaved') : (hasRenderedHair(head.hair) ? head.hair : 'shaved');
  const key = [face.id, baseCut, face.portrait ? null : head.beard].filter(Boolean).join('-');
  const box = view.headCuts[role][key];
  if (!box) throw new Error(`Missing ${camera} standing head mask for ${role} ${key}`);
  const masks = [{ url: `${view.folder}/head-masks/${role}/${key}.webp`, box }];
  if (!native && head.hair !== 'shaved' && (face.portrait || !hasRenderedHair(head.hair))) {
    const groom = standingHairSprite(role, face.id, head.hair, head.hairColor, view);
    if (groom) masks.push(groom);
  }
  return masks;
}

// Hair can fall in front of the fighter's own lapel. The same hair remains
// behind a raised forearm when compositing a different native stance.
export function standingGroomCut(camera, role, fighter) {
  const view = art[camera];
  if (!view || fighter?.look !== 'unreal') return [];
  const head = athleteHeadOf(fighter);
  const face = athleteFace(head.face);
  const presetGroom = face.portrait && usesOriginalPresetRender(fighter, face, head);
  if (head.hair === 'shaved' && !presetGroom) return [];
  if (presetGroom || (!face.portrait && hasRenderedHair(head.hair))) {
    const key = face.portrait ? `${face.id}-groom` : `${face.id}-${head.hair}-groom`;
    const box = view.headCuts[role][key];
    if (!box) throw new Error(`Missing ${camera} standing groom mask for ${role} ${key}`);
    return [{ url: `${view.folder}/head-masks/${role}/${key}.webp`, box }];
  }
  const sprite = standingHairSprite(role, face.id, head.hair, head.hairColor, view);
  return sprite ? [sprite] : [];
}

export function standingBeardErase(camera, role, fighter) {
  return fighter?.look === 'unreal' && needsStandingFacialHair(fighter) && standingFacialHair(fighter, camera, role)?.erase;
}

// A clean jaw may expose the gi or mat below a previously long beard. Cut
// that area out of the head matte while retaining any overlapping hairstyle.
export async function eraseStandingBeard(context, plate, grooms, helpers, offsetX = 0, offsetY = 0) {
  const [x,y,w,h] = plate.box;
  const cut = helpers.makeCanvas(w,h).getContext('2d');
  cut.drawImage(await helpers.loadImage(plate.url), 0, 0);
  cut.globalCompositeOperation = 'destination-out';
  for (const groom of grooms) {
    cut.drawImage(await helpers.loadImage(groom.url), groom.box[0]-x, groom.box[1]-y, groom.box[2], groom.box[3]);
  }
  context.save();
  context.globalCompositeOperation = 'destination-out';
  context.drawImage(cut.canvas, x-offsetX, y-offsetY);
  context.restore();
}

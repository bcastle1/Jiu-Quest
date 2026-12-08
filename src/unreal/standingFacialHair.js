import { selectedFacialHair } from './facialHair.js';
import boxes from './standingFacialHair.json' with { type: 'json' };

export function needsStandingFacialHair(fighter) {
  const style = selectedFacialHair(fighter);
  if (!style) return false;
  const nativeFace = ['original', 'dean'].includes(fighter?.athleteFace ?? 'original');
  return !(nativeFace && (style === 'none' || style === 'stubble') && style === (fighter?.athleteBeard ?? 'none'));
}

// All four cameras use 1620 × 1080 stage coordinates, including clip head
// cutouts whose source.box gives their origin in the same stage.
export function standingFacialHair(fighter, camera, role) {
  const style = selectedFacialHair(fighter);
  const face = fighter?.athleteFace ?? 'original';
  const key = `${camera}-${role}`;
  const box = style && boxes[face]?.[style]?.[key];
  if (!box) return null;
  const folder = `/assets/unreal-athlete/standing-beards/${face}/`;
  const erased = boxes[face].erase?.[style]?.[key];
  return { box, url: `${folder}${style}-${key}.webp`, ...(erased ? { erase: { box: erased, url: `${folder}erase-${style}-${key}.webp` } } : {}) };
}

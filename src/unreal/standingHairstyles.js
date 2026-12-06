import data from './standingHairstyles.json' with { type: 'json' };
import { hasFeminineBody } from './athleteBody.js';

// Each role has its own native side-camera capture. Close cuts follow the
// selected fighter's scalp contour, with a crop registered in scene pixels.
export function standingHairSprite(role, face, hair, color) {
  const box = data.boxes[role]?.[face]?.[hair];
  if (!box) return null;
  const folder = data.fitted.includes(hair) ? `fitted/${face}/` : '';
  const standing = hair === 'straight-bangs' ? 'standing/shoulders' + (hasFeminineBody(face) ? '/feminine' : '') : 'standing';
  return { url: `/assets/unreal-positions/${standing}/hairstyles/${role}/${folder}${hair}-${color}.webp`, box };
}


import data from './standingHairstyles.json' with { type: 'json' };

// Each camera has a native capture per role. Close cuts follow the selected
// fighter's scalp contour, with the crop registered in scene pixels.
export function standingHairSprite(role, face, hair, color, cameraArt) {
  const catalog = cameraArt?.hairstyles ?? data;
  const box = catalog.boxes[role]?.[face]?.[hair];
  if (!box) return null;
  const folder = catalog.fitted.includes(hair) ? `fitted/${face}/` : '';
  const root = cameraArt?.folder ?? '/assets/unreal-positions/standing';
  return { url: `${root}/hairstyles/${role}/${folder}${hair}-${color}.webp`, box };
}


import { selectedFacialHair } from './facialHair.js';
import faces from './frontFacialHair.data.json' with { type: 'json' };
import { UNREAL_ATHLETE } from './athlete.js';
import { athleteFace, athleteHeadOf } from './athleteHeadOptions.js';
import { usesOriginalPresetRender } from './athleteHeads.js';

// Pixel coordinates and projected landmarks are relative to the 900 × 1760 front image.
export function frontFacialHair(fighter, { includeNative = false } = {}) {
  const id = fighter?.athleteFace ?? 'original';
  const style = selectedFacialHair(fighter);
  const face = faces[id];
  if (!style || !face) return null;
  if (!includeNative && (id === 'original' || id === 'dean') && (style === 'none' || style === 'stubble')) return null;
  const [x, y, width, height] = face.box;
  const preserveScalp = !includeNative && face.nativeHairStyles.includes(style) &&
    usesOriginalPresetRender(fighter, athleteFace(id), athleteHeadOf(fighter));
  const prefix = `/assets/unreal-athlete/facial-hair/${id}/${style}`;
  return {
    url: `${prefix}${preserveScalp ? '-native' : ''}.png`,
    skinUrl: `${prefix}-skin.png`,
    eraseUrl: face.eraseStyles.includes(style) ? `${prefix}-erase.png` : null,
    box: face.box,
    landmarks: face.landmarks,
    style: {
      left: `${100 * x / UNREAL_ATHLETE.width}%`,
      top: `${100 * y / UNREAL_ATHLETE.height}%`,
      width: `${100 * width / UNREAL_ATHLETE.width}%`,
      height: `${100 * height / UNREAL_ATHLETE.height}%`,
    },
  };
}

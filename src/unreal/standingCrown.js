import { athleteHeadPicture } from './athleteHeads.js';
import { shavedCrownFace } from './shavedCrown.js';
import { standingHeadCut } from './standingAnimationAppearance.js';

// Omari's four standing masks. Measure width 45 pixels below the crown in
// the native 1620 × 1080 shot, then sample every 5% of that span as in the
// portrait. The two profiles and the over-the-shoulder view differ markedly.
const contours = {
  side: {
    lead:  [.417, .579, .700, .800, .882, .942, .981],
    other: [.419, .574, .694, .791, .869, .928, .968],
  },
  front: {
    lead:  [.408, .561, .672, .763, .841, .898, .944],
    other: [.431, .579, .687, .777, .846, .899, .939],
  },
};

// The photograph has a black studio background. Warp its RGB and the
// matching cutout alpha together so the moving silhouette has no dark rim.
function fitStandingCrown(photo, mask, camera, role) {
  const { width, data } = mask;
  const spans = [], centers = [];
  for (let y = 0; y < mask.height; y++) {
    let area = 0, moment = 0;
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3] / 255;
      area += alpha;
      moment += x * alpha;
    }
    spans.push(area);
    centers.push(area ? moment / area : 0);
  }
  const top = Math.floor(data.findIndex((value, i) => i % 4 === 3 && value >= 128) / (4 * width));
  const span = spans[top + 45];
  if (top < 0 || !span) return;
  const step = .05 * span;
  const shift = contours[camera][role].map((target, i) => {
    const y = top + step * (i + 1), row = Math.floor(y);
    const actual = spans[row] + (y - row) * (spans[row + 1] - spans[row]);
    return Math.max(0, actual / (target * span) - 1);
  });
  shift.unshift(shift[0]);
  shift.push(0);
  const source = photo.data.slice(), matte = data.slice();
  for (let y = 0; y < Math.min(mask.height, top + 8 * step); y++) {
    const depth = Math.max(0, (y - top) / step), i = Math.floor(depth);
    const amount = shift[i] + (shift[i + 1] - shift[i]) * (depth - i);
    if (!amount || !spans[y]) continue;
    for (let x = 0; x < width; x++) {
      const u = x + (x - centers[y]) * amount;
      const left = Math.floor(u), fraction = u - left;
      const dst = (y * width + x) * 4, src = (y * width + left) * 4;
      for (let c = 0; c < 4; c++) {
        const input = c === 3 ? matte : source;
        const output = c === 3 ? data : photo.data;
        const a = left >= 0 && left < width ? input[src+c] : 0;
        const b = left >= -1 && left + 1 < width ? input[src+c+4] : 0;
        output[dst+c] = a + fraction * (b - a);
      }
    }
  }
}

// Keep the revised alpha with this dressed canvas. The original plate is
// shared by transferred hairstyles and must stay unchanged in the image cache.
const masks = new WeakMap();

export async function registerStandingCrown(studio, camera, role, fighter, { loadImage, makeCanvas }) {
  if (fighter?.look !== 'unreal' || fighter.athleteHair !== 'shaved' || !shavedCrownFace(athleteHeadPicture(fighter).key)) return;
  const [{ url, box: [x,y,w,h] }] = standingHeadCut(camera, role, fighter);
  const matte = makeCanvas(w,h).getContext('2d', { willReadFrequently: true });
  matte.drawImage(await loadImage(url), 0, 0, w, h);
  const context = studio.getContext('2d');
  // The widest registered head spans 118 pixels. Its taper ends at row 47.
  const photo = context.getImageData(x,y,w,48), alpha = matte.getImageData(0,0,w,48);
  fitStandingCrown(photo, alpha, camera, role);
  context.putImageData(photo,x,y);
  matte.putImageData(alpha,0,0);
  if (!masks.has(studio)) masks.set(studio, new Map());
  masks.get(studio).set(url, matte.canvas);
}

export function standingCutImage(studio, url, loadImage) {
  return masks.get(studio)?.get(url) ?? loadImage(url);
}

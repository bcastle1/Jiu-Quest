import { photographedSkinWeight, selectedAthleteSkinTone, skinTones } from './athleteSkin.js';

// Registered 900 × 1760 photographs in sRGB. The first sample is the 75th
// percentile of the masked upper face (x 348–507, crown to row 184) without
// hair. The second is the median of the 19 × 19 wrist patch at (694, 853).
// Facial hair, bangs and the current pose must not change the calibration.
// The last two values are eye and mouth heights projected from the portrait landmarks.
const samples = {
  original: ['af7f69', 'af7d66', 138, 201], dean:    ['91624f', '8f5e46', 129, 199],
  mateo:    ['603e30', '5c372b', 138, 205], omari:   ['57372e', '482b23', 142, 208],
  orlando:  ['a16f57', 'a56e53', 142, 209], trey:    ['815744', '724433', 140, 204],
  tuya:     ['845744', '7f503e', 142, 207], victor:  ['aa7961', 'ad795e', 138, 205],
  vivian:   ['b88872', 'bb8a72', 140, 205], walter:  ['8e614d', '8d5c44', 143, 207],
  aera:     ['c79f86', 'c08b6b', 144, 212], aoi:     ['b07b5f', 'b47a58', 132, 204],
  cameron:  ['4e322a', '432720', 135, 201], bruce:   ['9b6f5e', 'a57561', 130, 195],
  celeste:  ['ba9683', 'ad7b66', 138, 204], etta:    ['885a47', '7f503d', 139, 206],
  isaiah:   ['482d26', '3c231c', 138, 203], jelena:  ['b68976', 'b88975', 156, 222],
  kelvin:   ['af7a5d', 'b47b5d', 135, 204],
};

const luma = (r, g, b) => (54 * r + 183 * g + 19 * b + 128) >> 8;
const rgb = hex => [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
const cache = new Map();

// Map the native midtone to the selected one. The two curves meet with
// the same slope and preserve both black creases and white highlights.
function exposure(value, from, to) {
  const slope = Math.min(1.25, Math.sqrt(to / from));
  if (value < from) return to * value / (value + slope * from / to * (from - value));
  const d = (value - from) * slope * (255 - from) / (255 - to);
  return to + (255 - to) * d / (255 - value + d);
}

// Keep texture and some local variation (blush, lips, freckles). Lifting
// the three channels independently exaggerates blue and red in shadows.
function grade(source, target) {
  const from = luma(...source), to = Math.max(1, Math.min(254, luma(...target)));
  const detail = Math.max(.32, .8 - Math.abs(to - from) / 200);
  const channels = source.map((value, c) => Float32Array.from({ length: 256 }, (_, y) => {
    const light = exposure(y, from, to);
    const shade = y < from ? y / from : (255 - y) / (255 - from);
    const tint = light < to ? light / to : (255 - light) / (255 - to);
    return light + (target[c] - to) * tint - detail * (y + (value - from) * shade);
  }));
  return { channels, detail, lift: to - from };
}

export function portraitFeatures(face) {
  const [, , eyes, mouth] = samples[face] ?? samples.original;
  return { eyes, mouth };
}

export function portraitSkin(fighter, body = false) {
  const selected = selectedAthleteSkinTone(fighter);
  if (!selected || fighter?.look === 'classic') return null;
  const target = skinTones[selected]?.photo ?? selected;
  const face = Object.hasOwn(samples, fighter.athleteFace) ? fighter.athleteFace : 'original';
  const [head, wrist, eyes, mouth] = samples[face];
  const source = body ? wrist : head;
  const key = face + source + target;
  if (!cache.has(key)) {
    if (cache.size >= 256) cache.delete(cache.keys().next().value);
    cache.set(key, { ...grade(rgb(source), rgb(target.slice(1))), eyes, mouth });
  }
  return cache.get(key);
}

const unit = n => Math.max(0, Math.min(1, n));

// The front matte includes lips, skin under stubble and gaps between brow
// hairs. Keep lip pigment and dark strands visible even at opposite tones.
export function tintFacePixel(data, i, transform, weight) {
  const { lift, eyes, mouth } = transform;
  const x = i / 4 % 400 - 200, y = Math.floor(i / 1600);
  const r = data[i], g = data[i + 1], b = data[i + 2];
  const lip = unit((1 - (x / 35) ** 2 - ((y - mouth) / 18) ** 2) * 2);
  if (lip) {
    const pigment = .55 + .45 * unit((b - g + 20) / 24);
    weight *= 1 - lip * pigment * (lift > 0 ? .66 : .33);
  }
  if (lift > 0 && y > eyes + 18) {
    const beard = unit((y - eyes - 18) / 32) * unit((mouth + 63 - y) / 18);
    const strand = Math.max(unit((24 - g) / 16) * unit((18 - (r - g)) / 12),
      unit((12 - (r - g)) / 10) * unit((g - 22) / 18));
    weight *= 1 - beard * strand;
  }
  if (lift < 0 && Math.abs(x) < 64 && y < eyes - 5) {
    const brow = unit((y - eyes + 39) / 10) * unit((eyes - y - 5) / 6);
    weight += brow * (Math.min(1, weight * 6) - weight);
  }
  tintPortraitPixel(data, i, transform, weight);
}

function tintPortraitPixel(data, i, transform, weight) {
  const { channels, detail } = transform;
  const y = luma(data[i], data[i + 1], data[i + 2]);
  for (let c = 0; c < 3; c++) {
    const value = data[i + c];
    data[i + c] += (channels[c][y] + value * detail - value) * weight;
  }
}

export function tintPortraitSkin(data, transform, scalpPixels = 0) {
  if (!transform) return;
  const scalpEnd = transform.lift > 0 ? scalpPixels * 4 : 0;
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    // The cropped shaved mask also covers the nearly grey rim light.
    // Skipping neutral pixels here leaves dark flecks on a lightened scalp.
    let weight = photographedSkinWeight(data[i], data[i + 1], data[i + 2]);
    if (i < scalpEnd) weight = Math.max(weight, unit((scalpEnd - i) / scalpPixels));
    if (weight) tintPortraitPixel(data, i, transform, weight);
  }
}

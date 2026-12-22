import nativeTones from './animationSkinColors.json' with { type: 'json' };

function validTone(tone) {
  return typeof tone === 'string' && /^#[\da-f]{6}$/i.test(tone) ? tone.toLowerCase() : null;
}

export function selectedAthleteSkinTone(fighter) {
  return validTone(fighter?.athleteSkinTone);
}

const channel = (hex, i) => parseInt(hex.slice(i * 2 + 1, i * 2 + 3), 16);
const curves = new Map();
// The Classic palette's darkest chips are near black. These midtone
// references express the same six choices under the Unreal studio lights.
const studioTones = {
  '#f1c6a8': '#eaba97', '#d99b71': '#d99b71', '#a86b4d': '#b27c58',
  '#6f432f': '#916346', '#3d241b': '#724a32', '#120805': '#563624',
};

export function studioSkinTone(value) {
  const selected = validTone(value);
  return studioTones[selected] ?? selected;
}

export function renderedAthleteSkinTone(fighter) {
  return studioSkinTone(fighter?.athleteSkinTone);
}

// Keep photographic highlights and shadow detail as the midtones change.
// The swatches and the roster reference colors are both in sRGB.
export function skinToneTransform(fighter) {
  const tone = renderedAthleteSkinTone(fighter);
  if (!tone || fighter?.look === 'classic') return null;
  const source = Object.hasOwn(nativeTones, fighter?.athleteFace) ? nativeTones[fighter.athleteFace] : nativeTones.original;
  const key = source + tone;
  if (curves.has(key)) return curves.get(key);
  const curve = [0, 1, 2].map(i => {
    const from = (channel(source, i) + 12) / 360;
    const to = (channel(tone, i) + 12) / 360;
    const ratio = (to / (1 - to)) / (from / (1 - from));
    return Uint8ClampedArray.from({ length: 256 }, (_, value) => {
      const v = value / 255;
      return 255 * (v * ratio) / (1 + (ratio - 1) * v);
    });
  });
  if (curves.size >= 128) curves.clear();
  curves.set(key, curve);
  return curve;
}

// RGB coverage for photographed skin on a neutral render. Lights, grey
// cloth, deep creases and transparent edges retain their original detail.
export function photographedSkinWeight(r, g, b) {
  if (r <= g || r <= b || g + 3 < b || r < 15) return 0;
  return Math.min(1, (r - g) / 8, (r - b) / 14, (r - 14) / 20);
}

export function tintSkinPixels(data, transform, start = 0, end = data.length) {
  if (!transform) return data;
  const [red, green, blue] = transform;
  for (let i = start; i < end; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (!data[i + 3]) continue;
    const weight = photographedSkinWeight(r, g, b);
    if (!weight) continue;
    data[i] = r + (red[r] - r) * weight;
    data[i + 1] = g + (green[g] - g) * weight;
    data[i + 2] = b + (blue[b] - b) * weight;
  }
  return data;
}

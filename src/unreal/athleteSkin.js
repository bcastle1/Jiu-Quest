import nativeTones from './animationSkinColors.json' with { type: 'json' };

function validTone(tone) {
  return typeof tone === 'string' && /^#[\da-f]{6}$/i.test(tone) ? tone.toLowerCase() : null;
}

export function selectedAthleteSkinTone(fighter) {
  return validTone(fighter?.athleteSkinTone);
}

const channel = (hex, i) => parseInt(hex.slice(i * 2 + 1, i * 2 + 3), 16);
const curves = new Map();
// Keep the six saved IDs stable. The 3D renderer lights its own pigment,
// while the photographs already include the studio light and exposure.
export const skinTones = {
  '#f1c6a8': { label: 'Light',      pigment: '#f0c3ad', photo: '#cfa18b' },
  '#d99b71': { label: 'Warm light', pigment: '#dca486', photo: '#ba886e' },
  '#a86b4d': { label: 'Tan',        pigment: '#c18a66', photo: '#a57254' },
  '#6f432f': { label: 'Deep',       pigment: '#9e694b', photo: '#85553e' },
  '#3d241b': { label: 'Dark',       pigment: '#774a36', photo: '#653e2e' },
  '#120805': { label: 'Very dark',  pigment: '#543326', photo: '#472a21' },
};

export function studioSkinTone(value) {
  const selected = validTone(value);
  return skinTones[selected]?.pigment ?? selected;
}

export function renderedAthleteSkinTone(fighter) {
  return studioSkinTone(fighter?.athleteSkinTone);
}

// Keep photographic highlights and shadow detail as the midtones change.
// The swatches and the roster reference colors are both in sRGB.
export function skinToneTransform(fighter) {
  const tone = renderedAthleteSkinTone(fighter);
  if (!tone || fighter?.look === 'classic') return null;
  return filmSkinCurves(fighter?.athleteFace, tone);
}

// A study pair already contains resolved pigment, including the original
// fighter's native #d99b71. Never reinterpret it as a saved swatch.
export function filmSkinCurves(face, tone) {
  const source = Object.hasOwn(nativeTones, face) ? nativeTones[face] : nativeTones.original;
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

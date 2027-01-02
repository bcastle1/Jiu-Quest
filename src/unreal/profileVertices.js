import { portraitFeatures } from './portraitSkin.js';

const stride = 52;
const width = 3 * 416;
const height = 448;
const clamp = (x, low, high) => Math.min(high, Math.max(low, x));
const mix = (a, b, t) => a + (b - a) * t;
function smoothstep(low, high, x) {
  const t = clamp((x - low) / (high - low), 0, 1);
  return t * t * (3 - 2 * t);
}

// The GPU filters the Profile texture in linear light. Unreal reads the
// wardrobe in sRGB and converts to linear once in FArmbarClip::Load.
const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
});
const srgb = v => Math.round(255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055));

// One 260 x 280 camera projects into a 416 x 448 cell. Bilinear sampling
// is centered on texels, with rows counted from the top of the canvas.
function sample(pixels, x, y, weight, color) {
  if (weight <= 0) return;
  const u = clamp(x * width / 780 - .5, 0, width - 1);
  const v = clamp(y / 280, .03, .97) * height - .5;
  const col = Math.floor(u), row = Math.floor(v);
  const left = 4 * (row * width + col), right = col === width - 1 ? left : left + 4;
  const down = 4 * width;
  for (let c = 0; c < 4; c++) {
    const a = pixels[left + c], b = pixels[right + c];
    const d = pixels[left + down + c], e = pixels[right + down + c];
    const top = c === 3 ? mix(a, b, u - col) / 255 : mix(linear[a], linear[b], u - col);
    const bottom = c === 3 ? mix(d, e, u - col) / 255 : mix(linear[d], linear[e], u - col);
    color[c] += weight * mix(top, bottom, v - row);
  }
}

// Match studyPortrait.js on Unreal's vertex-color mesh before the first
// pose. The caller supplies one dressed face, beard or haircut at a time.
export function applyProfileVertices(vertices, portrait, groom = false) {
  const { pixels, id, crown } = portrait ?? {};
  if (!(vertices instanceof Uint8Array) || vertices.byteLength % stride ||
      !(pixels instanceof Uint8ClampedArray || pixels instanceof Uint8Array) ||
      pixels.length !== width * height * 4 || !Number.isFinite(crown)) return 0;
  const { eyes, mouth } = portraitFeatures(id);
  const eye = 112 + .62 * (eyes - 135);
  const data = new DataView(vertices.buffer, vertices.byteOffset, vertices.byteLength);
  const photo = new Float32Array(4);
  let mapped = 0;
  for (let i = 0; i < vertices.length; i += stride) {
    if (data.getUint16(i + 28, true) >= 130) continue; // Independently animated eyes.
    const x = data.getFloat32(i, true), h = data.getFloat32(i + 8, true);
    // Inline playback reflects Unreal's Y axis before computing depth.
    const depth = 36 + data.getFloat32(i + 4, true);
    if (!Number.isFinite(x + h + depth)) continue;
    const wrap = smoothstep(4.6, 8.1, depth) * (1 - smoothstep(5.7, 7.6, Math.abs(x)));
    let weight;
    if (groom) {
      weight = .68 * smoothstep(156, 167, h);
    } else {
      const socket = Math.hypot((Math.abs(x) - 3.3) / 1.9, (h - 161.4) / .97);
      weight = smoothstep(149, 152, h) * (1 - smoothstep(172, 176, h))
        * mix(.58 * smoothstep(-4, 1, depth), 1, wrap) * smoothstep(.7, 1.58, socket);
    }
    if (!weight) continue;
    let y = h < 161.4 ? eye + (161.4 - h) * (mouth - eyes) * .62 / 7.25
      : eye + (crown - eye) * (h - 161.4) / 15;
    const scale = groom ? .94 - .26 * smoothstep(169, 179, h) : 1;
    if (groom) y = Math.max(crown + 4, y);
    const rear = groom ? 1 - smoothstep(-5, 2, depth) : 0;
    photo.fill(0);
    sample(pixels, 132.7 + 5.75 * x * scale, y, wrap * (1 - rear), photo);
    sample(pixels, 390 - 5.62 * (5.18 + .86 * (depth - 3) * scale), y, (1 - wrap) * (1 - rear), photo);
    sample(pixels, 650 - 5.5 * (.97 * x + .26 * depth) * scale, y, rear, photo);
    weight *= smoothstep(.55, .98, photo[3]);
    if (!weight) continue;
    for (let c = 0; c < 3; c++) {
      const base = linear[vertices[i + 24 + c]];
      const tint = groom ? Math.min(photo[c], base * 2 + .005) : photo[c];
      vertices[i + 24 + c] = srgb(mix(base, tint, weight));
    }
    mapped++;
  }
  return mapped;
}

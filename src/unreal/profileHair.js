import hairTones from './profileHairTones.json' with { type: 'json' };

// The interchangeable hair sheets use a power curve for storage only.
// Dark locks can span just a handful of ordinary 8-bit values. Expand
// those values before WebP compression, then undo that expansion before
// applying the same shadow, midtone and highlight ramp as the portrait.
const unpack = Float32Array.from({ length: 256 }, (_, i) => 255 * (i / 255) ** 2.2);

export function shadeProfileHair(data, knots, color) {
  const shades = hairTones[color];
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    const r = unpack[data[i]], g = unpack[data[i + 1]], b = unpack[data[i + 2]];
    if (!shades) {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      continue;
    }
    const value = .2126 * r + .7152 * g + .0722 * b;
    const lo = value <= knots[1] ? 0 : 1;
    const t = (value - knots[lo]) / Math.max(1, knots[lo + 1] - knots[lo]);
    for (let c = 0; c < 3; c++) {
      data[i + c] = shades[lo][c] + t * (shades[lo + 1][c] - shades[lo][c]);
    }
  }
}

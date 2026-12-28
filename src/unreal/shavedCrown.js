import scalps from './athleteScalps.json' with { type: 'json' };

// Smooth fit to Omari's front silhouette. Both distance below the apex
// and full span at that height are fractions of the width at the temples.
export function omariCrownWidth(depth) {
  const t = Math.max(0, Math.min(1, 2 * depth));
  return Math.sqrt(1 - (1 - t) ** 2 * (1 + .73 * t - .10 * t * t));
}

// Excess width relative to Omari's shaved outline, as a percentage of the
// reference span at each depth. Measure down from the crown in steps of 5%
// of the fighter's own temple width. The last stop keeps the brows fixed.
// The four faces already close to this outline keep their native renders.
const excess = {
  dean:    [14, 14, 10,  9, 7, 4, 2, 1, 0],
  mateo:   [ 5,  6,  6,  5, 3, 1, 0, 0, 0],
  trey:    [18, 17, 13, 10, 7, 4, 2, 1, 0],
  tuya:    [ 0,  1,  5,  7, 6, 4, 2, 1, 0],
  victor:  [17, 17, 12,  9, 7, 5, 4, 2, 0],
  vivian:  [ 3,  7,  7,  7, 5, 3, 1, 0, 0],
  walter:  [18, 18, 13,  9, 6, 4, 2, 1, 0],
  aera:    [ 9, 12,  8,  5, 3, 1, 0, 0, 0],
  aoi:     [ 9, 13, 10,  8, 5, 2, 0, 0, 0],
  cameron: [13, 12,  9,  8, 7, 5, 3, 2, 0],
  bruce:   [30, 26, 18, 13, 8, 5, 2, 1, 0],
  celeste: [22, 20, 15, 12, 8, 5, 2, 1, 0],
  etta:    [15, 17, 12,  9, 5, 2, 0, 0, 0],
  isaiah:  [ 3,  7,  8,  9, 8, 6, 4, 3, 0],
  kelvin:  [15, 12,  7,  6, 4, 2, 1, 0, 0],
};

// Read the visible picture key. Other styles can use the very same bald
// plate under their hair, and an earlier choice can still be on screen.
export function shavedCrownFace(key) {
  const [face, hair] = key?.split('/') ?? [];
  return hair === 'shaved' && Object.hasOwn(excess, face) ? face : null;
}

export function shavedCrownBottom(face) {
  const { top, width } = scalps[face];
  return top + width * .4;
}

// The front displacement map spans 72 source pixels. Sample farther out on
// either side, keeping the center fixed. A vertical gradient fades the shift
// back to neutral at the rate measured on each face.
export function shavedCrownField(face) {
  const { cx, top, width } = scalps[face];
  const bottom = shavedCrownBottom(face);
  const radius = width * .6;
  const red = Math.round(radius * .3 * 255 / 72);
  // Extend both paints into the background, and the neutral paint past the
  // lower edge. Partial coverage of a fractional edge mustn't move a temple.
  const span = `x="${cx - radius}" width="${2 * radius}"`;
  const stops = excess[face].map((amount, i) =>
    `<stop offset="${i / 8}" stop-color="rgb(128,128,0)" stop-opacity="${1 - amount / 30}"/>`);
  return `<linearGradient id="crown">
    <stop offset="0" stop-color="rgb(${128 - red},128,0)"/>
    <stop offset="1" stop-color="rgb(${128 + red},128,0)"/>
  </linearGradient>
  <linearGradient id="temples" gradientUnits="userSpaceOnUse" x2="0" y1="${top}" y2="${bottom}">${stops.join('')}</linearGradient>
  <rect ${span} y="${top - 6}" height="${bottom - top + 12}" fill="url(#crown)"/>
  <rect ${span} y="${top - 12}" height="${bottom - top + 24}" fill="url(#temples)"/>`;
}

// Dean and all styled presets share FACE_THUMB_CROP in the native builder.
export function shavedThumbnailField(face) {
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="267 0 324 324">
    <rect x="267" width="324" height="324" fill="rgb(128,128,0)"/>${shavedCrownField(face)}</svg>`);
}

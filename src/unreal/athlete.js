// The Unreal athlete as tintable still layers. Unreal rendered the same frozen
// frame three times: white gi, black gi, and black gi with a white belt.
// tools/build_unreal_athlete_layers.py turns those aligned renders into four
// layers that the page adds together:
//
//   picture = base + jacket * giTop + pants * giPants + belt * beltColor
//
// base is the black-gi, black-belt render. With every color white the sum gives
// back the white-gi render; every other color is computed, not rendered.
// Nothing here starts a stream or selects the combat renderer.
// The patch picker and full-body portrait share the same transparent artwork.
export const emblemAssets = Object.freeze({
  none: '/assets/emblems/none.png',
  triangle: '/assets/emblems/triangle.png',
  lion: '/assets/emblems/lion.png',
  wave: '/assets/emblems/wave.png',
  star: '/assets/emblems/star.png',
  phoenix: '/assets/emblems/phoenix.png',
  mountain: '/assets/emblems/mountain.png',
});

const ASSET_ROOT = '/assets/unreal-athlete/athlete-01';

export const UNREAL_ATHLETE = Object.freeze({
  id: 'athlete-01',
  view: 'front',
  width: 900,
  height: 1760,
  layers: Object.freeze({
    base: `${ASSET_ROOT}/front-base.webp`,
    jacket: `${ASSET_ROOT}/front-jacket.webp`,
    pants: `${ASSET_ROOT}/front-pants.webp`,
    belt: `${ASSET_ROOT}/front-belt.webp`,
  }),
  // Head and collar inside the 900 x 1760 layer, for round portraits.
  portrait: Object.freeze({ left: 280, top: 18, size: 300 }),
  // The published layer files. A re-encode or a swapped file fails the tests.
  files: Object.freeze({
    base: Object.freeze({ bytes: 35790, sha256: '6a9e772bc6f11c03917bbae8ffe1380dc7360b976deeeeb8d252d46ad9e7b9c4' }),
    jacket: Object.freeze({ bytes: 16748, sha256: '48b5f1e960723166ffdcff4b5992578a97e487f19f8863b7930c3cf991434269' }),
    pants: Object.freeze({ bytes: 19040, sha256: 'f733d2eef8902f5d2edfddb058d7a0c3cd394018351606a08bfdcb9d7a47895c' }),
    belt: Object.freeze({ bytes: 6614, sha256: '205694e9c4640181278f274710b221de8b5669a7a96038eab79f5163cecb289a' }),
  }),
  // The three Athletic V2 original-face front reference renders used by the layer builder.
  sources: Object.freeze({
    'gi-white.png': '0d313620a258884d4a3e527bd93d217993696df3ed876ba61215b7fa45435887',
    'gi-black.png': '25b27b4777c62fc5554ed2619f64b2d8ee9c50ababc2bea285b4f649e6056570',
    'belt-white.png': 'cfcd6f89f2dd4ebd8952e06c474af890ec98ff00419a9d609ba97ab5e172bd09',
  }),
});

const HEX = /^#[\da-f]{6}$/i;
// Only six-digit hex colors reach a style attribute.
export const safeHexColor = (value, fallback = '#f8fbff') => (typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : fallback);
const safeColor = safeHexColor;

// A fine light edge keeps the dark embroidery legible on a dark gi.
export function patchEdge(garment) {
  const [r, g, b] = safeColor(garment).slice(1).match(/../g).map(pair => parseInt(pair, 16));
  return .21 * r + .72 * g + .07 * b < 115 ? 'rgba(255,244,216,.9)' : 'rgba(15,12,9,.48)';
}

export function usesUnrealAthlete(fighter) {
  return fighter?.look === 'unreal';
}

// Only six-digit hex colors reach a style attribute. Anything else falls back
// to a white gi and a white belt.
export function unrealAthleteColors(fighter, beltColor) {
  return {
    jacket: safeColor(fighter?.giTop, '#f8fbff'),
    pants: safeColor(fighter?.giPants, '#f8fbff'),
    belt: safeColor(beltColor, '#f8fbff'),
  };
}

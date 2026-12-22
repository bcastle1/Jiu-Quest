import fit from './standingFit.json' with { type: 'json' };
import eyeTiles from './standingEyeTiles.json' with { type: 'json' };
import shoulders from './standingShoulders.json' with { type: 'json' };

// The opening and closing keys of the greeting use the same neutral side
// registration as wrestling. Named poses use the exact wardrobe photograph.
const shoulderAtlas = new URL('./standingShoulders.png', import.meta.url).href;
export const referenceShoulders = new URL('./standingShoulderReference.png', import.meta.url).href;

export function standingShoulderFit(shot) {
  const key = shot.wardrobe ? shot.wardrobe.base.split('/').pop() : shot.camera;
  if (!shoulders[key]) return null;
  const [x, y, ...bounds] = shoulders[key];
  return { grid: shoulderAtlas, tile: [x, y, 271, 181], scale: .25, bounds };
}

// These fitted plates and gaze tiles were photographed against the previous side pose.
const fittedSequence = '/Game/StandingPortrait_20261205_v3final/LS_StandingReference';

// The current neutral side camera has its own collar and head registration.
// Fit the fully dressed subject so hair, skin and collar stay in the same pose.
export const referenceNeckFit = {
  sequence: '/Game/StandingPortrait_20261206_v4a/LS_StandingReference',
  grid: new URL('./standingReferenceNeck.png', import.meta.url).href,
  bounds: [430, 0, 800, 348],
  fraction: .04,
  scale: .04 * 1620 / 255,
};

function place(box, still) {
  const [x, y, width, height] = box;
  return {
    left: x / still.width * 100 + '%',
    top: y / still.height * 100 + '%',
    width: width / still.width * 100 + '%',
    height: height / still.height * 100 + '%',
  };
}

export function fittedStandingJackets(still, layers) {
  if (still.sourceSequence !== fittedSequence) return [];
  return Object.entries(fit).map(([role, { box }]) => {
    const layer = role + 'Jacket';
    const jacket = layers[layer] ?? still.layers[layer];
    const pants = layers[role + 'Pants'] ?? still.layers[role + 'Pants'];
    return {
      role,
      layer,
      url: jacket.replace('/standing/', '/standing/shoulders/'),
      waistUrl: pants.replace('/standing/', '/standing/shoulders/').replace('-pants.webp', '-waist.webp'),
      style: place(box, still),
    };
  });
}

export function fittedStandingKit(fit, layer) {
  const patch = fit.find(part => layer.startsWith(part.role));
  if (!patch || layer === patch.layer) return patch;
  return {
    url: patch.waistUrl,
    style: { ...patch.style, backgroundPosition: layer.endsWith('Pants') ? 'top' : 'bottom' },
  };
}

export function fittedStandingEyes(still, heads) {
  if (still.sourceSequence !== fittedSequence) return [];
  return heads.map(({ role, url }) => {
    const stem = url.split('/').pop().replace(/\.webp$/, '');
    const face = stem.split('-')[1];
    const atlas = eyeTiles[role][face];
    const column = atlas.names.indexOf(stem);
    return {
      role,
      url: `/assets/unreal-positions/standing/shoulders/eyes-${role}-${face}.webp`,
      style: {
        ...place(atlas.box, still),
        backgroundSize: `${100 * atlas.names.length}% 100%`,
        backgroundPosition: `${100 * column / (atlas.names.length - 1)}% 0`,
      },
    };
  });
}

// The source crop is rendered into a 3:2 stage at every viewport width. Apply
// the camera-space head transform about the sprite's own top-left corner.
export function fittedStandingSprite(part, still) {
  if (still.sourceSequence !== fittedSequence) return part.style;
  const [a, b, tx, c, d, ty] = fit[part.role].transform;
  const { left, top, width, height } = part.style;
  const x = parseFloat(left) * still.width / 100;
  const y = parseFloat(top) * still.height / 100;
  const spriteWidth = parseFloat(width) * still.width / 100;
  const spriteHeight = parseFloat(height) * still.height / 100;
  const dx = (a * x + b * y + tx - x) / spriteWidth * 100;
  const dy = (c * x + d * y + ty - y) / spriteHeight * 100;
  return {
    ...part.style,
    transformOrigin: '0 0',
    transform: `translate(${dx}%, ${dy}%) matrix(${a}, ${c}, ${b}, ${d}, 0, 0)`,
  };
}

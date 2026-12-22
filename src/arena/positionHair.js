// Distances from each ear to the nape, forehead and crown on the position
// paintings. Where the face is hidden, use the painted head angle directly.
const scalps = {
  standing: [[45,82,82], [43,87,88]],
  kneeling: [[56,88,90], [48,97,96]],
  guard: [[40,102,102], [65,100,114]],
  'half-guard': [[48,124,126], [35,145,144]],
  'side-control': [[84,42,97,1.16,1], null], // Second athlete uses the front atlas.
  mount: [[43,108,105], [49,100,115]],
  'back-control': [[32,120,104], [34,122,105]],
  turtle: [[40,131,119], [92,94,135,-1.61,-1]],
};

// Ear opening (in the full side atlas), root extents and fringe lift. Use the
// root line so that curls, ponytails and spikes retain their extra volume.
const roots = {
  'shadow spikes': [143,272,74,207,190,52],
  'short fade': [527,254,43,205,185,4],
  'braided top': [929,254,54,202,175,6],
  'curly guard': [1292,260,56,217,187,4],
  'wave cut': [1685,260,52,215,182,12],
  'storm tail': [188,640,71,196,192,22],
  'crew cut': [539,619,47,206,178,2],
  mohawk: [911,622,49,196,166,0],
  'long hair': [1306,623,89,184,182,10],
  'slicked back': [1697,622,59,208,181,2],
};

export function positionHair(key, role, target, name, crop) {
  const scalp = scalps[key][role];
  if (!scalp || name === 'bald') return null;
  const [nape, brow, crown, tilt, facing = target.facing] = scalp;
  const [earX, earY, back, front, top, lift] = roots[name] ?? roots['shadow spikes'];
  const [x, y, width, height] = crop;
  const [ax, ay] = target.ear;
  const angle = tilt ?? Math.atan2(target.eye[1] - ay, target.eye[0] - ax) - Math.atan2(29, 227 * facing);
  const split = earX - x;
  // Composite at twice the output resolution, aligned to integer pixel edges.
  const rearWidth = Math.round(2 * split * nape / back);
  const frontWidth = Math.round(2 * (width - split) * brow / front);
  const h = Math.round(2 * height * crown / top);
  const rise = Math.ceil(h * lift / height);
  return { angle, facing, split, rearWidth, frontWidth, h, rise, pivotY: rise + h * (earY - y) / height };
}

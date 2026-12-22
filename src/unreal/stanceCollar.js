// The stance and technique players share the packed Unreal wardrobe. Fit a
// copy once per loaded part, before the second fighter's joint offset is added.
const fittedParts = new WeakMap();

function fade(start, end, value) {
  const t = Math.min(1, Math.max(0, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

// The body is cropped under the jacket. Overlap the newly exposed V and
// extend the top of the throat just inside the portrait when the chin lifts.
function fitThroat(data, p, x, y, z) {
  const width = Math.abs(x);
  if (z < 124 || y < -34 || width > 8) return;
  const chest = fade(124,136,z) * fade(149.5,145,z) * fade(-33,-28,y) * fade(8,3,width);
  const throat = fade(146,150.5,z) * fade(-34,-30,y) * fade(6,3,width);
  data[p] *= 1 + .31 * chest;
  data[p+1] += 1.58 * chest * fade(6.4,3,width) - .18 * throat;
  data[p+2] += 1.5 * throat;
}

function fitLapels(data, p, bones, b, x, y, z) {
  const width = Math.abs(x);
  if (z < 128 || y < -39 || width > 12) return;

  // Bind coordinates in cm. +Y faces forward. Slope both layers down from
  // the nape, tuck their outer tips into the roll and narrow the opening.
  const front = fade(-39,-28,y) * fade(133,153,z) * fade(10,7,width);
  const tip = fade(6,9.2,width) * fade(151,154,z) * fade(-36,-32,y);
  const opening = fade(-31,-23,y) * fade(128,143,z) * fade(10,2,width);
  data[p] = (x - 1.72 * Math.sign(x) * tip) * (1 - .39 * opening);
  data[p+1] += front * (.08 - 2.55 * fade(-28,-19,y)) - .98 * tip;
  data[p+2] -= 3.75 * front + 1.18 * tip;

  // The top three rows used to follow the skull all the way to the chest
  // seam. Share the turn with the neck, then settle onto the sternum.
  const blend = fade(-36,-32,y) * fade(11.5,8.8,width) * fade(137,147,z);
  if (!blend) return;
  const head = .33 * fade(-20,-34,y);
  const neck = .56 * fade(-19,-32,y);
  const clavicle = .036 * width * fade(-31,-20,y);
  const joints = [4, 53, 54, x > 0 ? 5 : 29];
  const weights = [1-head-neck-clavicle, neck, head, clavicle].map(w => w * blend);
  for (let k = 0; k < 4; k++) {
    // Fold minor influences into the upper spine to retain four slots.
    const slot = joints.indexOf(bones[b+k]);
    weights[slot < 0 ? 0 : slot] += (1 - blend) * data[p+9+k];
  }
  bones.set(joints, b);
  data.set(weights, p+9);
}

export function fitStanceCollar(name, bytes) {
  if (name !== 'jacket' && name !== 'body') return bytes;
  if (fittedParts.has(bytes)) return fittedParts.get(bytes);
  const fitted = bytes.slice(0);
  const [count] = new Uint32Array(fitted, 0, 1);
  const data = new Float32Array(fitted, 8), bones = new Uint16Array(fitted, 8);
  // 52-byte vertices, with four uint16 joint indices at byte 28.
  for (let i = 0; i < count; i++) {
    const p = i * 13;
    const x = data[p], y = data[p+1], z = data[p+2];
    if (name === 'jacket') fitLapels(data, p, bones, i*26+14, x, y, z);
    else fitThroat(data, p, x, y, z);
  }
  fittedParts.set(bytes, fitted);
  return fitted;
}

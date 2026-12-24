import { Vector3 } from 'three';

const ease = t => t <= 0 ? 0 : t >= 1 ? 1 : t*t*(3-2*t);

// The hand and forearm share a pivot, but the average of their two rotations
// can flatten the wrist. Recover a round section in the plane of that blend.
function wristBasis() {
  const y = new Vector3(), z = new Vector3(), axis = new Vector3();
  const dy = new Vector3(), dz = new Vector3();
  function fit(m, base, hand) {
    const i = base + 12*hand;
    const mid = k => .5*(m[i+k] + m[i+k-12]);
    y.set(mid(1),mid(5),mid(9));
    z.set(mid(2),mid(6),mid(10));
    axis.crossVectors(y,z).normalize();
    // Polar rotation of the two transverse columns, without biasing either one.
    dy.crossVectors(z,axis).add(y).normalize();
    dz.crossVectors(axis,dy).multiplyScalar(1.32).sub(z);
    dy.multiplyScalar(1.21).sub(y);
  }
  return { fit, dy, dz };
}

// Read the original influences once. Only the short band between the palm
// and the lining moves to CPU skinning. Both viewers use Unreal centimetres.
export function prepareWrists(position, normal, joints, weights, reflectY = false) {
  const sections = [wristBasis(), wristBasis()];
  const samples = [];
  const sign = reflectY ? -1 : 1;
  for (let i = 0; i < position.length; i += 3) {
    const x = position[i], d = 70.64873 - Math.abs(x);
    if (d <= -3.6 || d >= 7.8) continue;
    const y = sign*position[i+1], z = position[i+2];
    const dy = y+39.24, dz = z-142.547;
    const fade = ease((d+3.6)/3.6)*ease((7.8-d)/5.8)*ease((4.6-Math.hypot(dy,dz))/1.8);
    if (!fade) continue;
    const links = [];
    for (let k = i/3*4; k < i/3*4+4; k++) {
      if (weights[k]) links.push({ offset: 12*joints[k], weight: weights[k] });
    }
    samples.push({
      i, x, y, z, links, side: x > 0 ? 0 : 1, radialY: dy*fade, radialZ: dz*fade,
      nx: normal[i], ny: sign*normal[i+1], nz: normal[i+2],
    });
  }
  function pose(m, base, strength) {
    sections[0].fit(m,base,8);
    sections[1].fit(m,base,32);
    for (const { i, x, y, z, nx, ny, nz, links, side, radialY, radialZ } of samples) {
      const { dy, dz } = sections[side];
      const factor = strength?.[side] ?? 1;
      for (let k = 0; k < 3; k++) {
        let p = 0, n = 0;
        for (const { offset, weight } of links) {
          const j = base + offset + 4*k;
          p += weight*(m[j]*x + m[j+1]*y + m[j+2]*z + m[j+3]);
          n += weight*(m[j]*nx + m[j+1]*ny + m[j+2]*nz);
        }
        const delta = factor*(dy.getComponent(k)*radialY + dz.getComponent(k)*radialZ);
        // A planted hand can spread along the mat but cannot sink through it.
        position[i+k] = p + (k === 2 ? Math.max(Math.min(0,-2.94-p),delta) : delta);
        normal[i+k] = n;
      }
    }
  }
  return { pose, vertices: samples.map(s => s.i/3) };
}

// A held wrist yields against a grip, face or garment. Ease over a quarter
// second on each side of the contact interval in the original 24 fps take.
export function wristContacts(table, slug) {
  const frames = [];
  for (const line of table.split(/\r?\n/)) {
    if (!line.startsWith('{"'+slug+'",')) continue;
    const [actor, hand, from, to, limit] = line.slice(line.indexOf(',')+1,-2).split(',').map(Number);
    const side = hand === 8 ? 0 : 1;
    for (let i = Math.max(0,from-5); i <= to+5; i++) {
      const strength = limit + (1-limit)*ease(Math.max(from-i,i-to)/6);
      const pair = frames[i] ??= [[],[]];
      pair[actor][side] = Math.min(pair[actor][side] ?? 1,strength);
    }
  }
  return frames;
}

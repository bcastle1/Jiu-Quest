import { BufferAttribute, MathUtils, SkinnedMesh, Vector3 } from 'three';

const ease = MathUtils.smoothstep;

// The opening keeps the body atlas below the jaw. Tuck the remaining lip of
// that cut into the portrait without changing the other actor's shared buffer.
export function fitOpeningBody(body, bind) {
  const p = new Vector3();
  body.geometry = body.geometry.clone();
  const neck = body.geometry.attributes.position;
  for (let i = 0; i < neck.count; i++) {
    p.fromBufferAttribute(neck, i).applyMatrix4(body.skeleton.boneInverses[54]);
    if (p.y < -.105 || p.y > .02 || Math.abs(p.x) > .1) continue;
    const blend = ease(p.y, -.092, -.057);
    const radius = Math.hypot(p.x, p.z);
    if (radius <= .042) continue;
    const scale = 1 - blend * (1 - .042 / radius);
    p.set(p.x * scale, p.y, p.z * scale).applyMatrix4(bind);
    neck.setXYZ(i, p.x, p.y, p.z);
  }
}

// Some portraits end at the underside of the chin. Other cuts continue
// around the nape, so only bridge the forward edges above the throat.
function roundChin(geometry) {
  const p = geometry.attributes.position, index = geometry.index.array;
  const edges = new Map();
  for (let i = 0; i < index.length; i++) {
    const a = index[i], b = index[i % 3 === 2 ? i-2 : i+1];
    if (p.getY(a) > -.061 || p.getY(b) > -.061 || p.getZ(a) < .017 || p.getZ(b) < .017) continue;
    // Interior edges are traversed in both directions.
    if (!edges.delete(b * p.count + a)) edges.set(a * p.count + b, [a,b]);
  }
  if (!edges.size) return;
  const border = [...edges.values()];
  // Join the ends of longer cuts inside the neck. This keeps the fan
  // closed even when looking straight up under a tilted head.
  const starts = new Set(border.map(([a]) => a)), ends = new Set(border.map(([,b]) => b));
  const rim = [...new Set([...starts, ...ends])];
  const first = rim.find(i => !ends.has(i)), last = rim.find(i => !starts.has(i));
  if (first !== undefined && last !== undefined) border.push([last, first]);
  // An intermediate ring controls the curve and gives the throat its own
  // blend of head and neck weights when the chin lifts.
  const low = Math.min(...rim.map(i => p.getZ(i)));
  const high = Math.max(...rim.map(i => p.getZ(i)));
  const chin = p.count + rim.length;
  const inside = new Map(rim.map((v,i) => [v, p.count+i]));
  for (const [name, attr] of Object.entries(geometry.attributes)) {
    const stride = attr.itemSize;
    const data = new attr.array.constructor((chin+1) * stride);
    data.set(attr.array);
    for (let k = 0; k < stride; k++) {
      let target = rim.reduce((sum,v) => sum + attr.getComponent(v,k), 0) / rim.length;
      if (name === 'position' && k === 1) target -= .004;
      if (name === 'position' && k === 2) target = (low + high) / 2;
      data[chin*stride+k] = target;
      for (const v of rim) {
        data[inside.get(v)*stride+k] = .55 * attr.getComponent(v,k) + .45 * target;
      }
    }
    geometry.setAttribute(name, new BufferAttribute(data, stride));
  }
  const faces = Array.from(index);
  for (const [a,b] of border) {
    const c = inside.get(a), d = inside.get(b);
    faces.push(b,a,c, b,c,d, d,c,chin);
  }
  geometry.setIndex(faces);
}

// Subdivide only the exposed profile. A shared midpoint for each indexed
// edge keeps triangles bordering the edit connected, even at the ears.
function subdivide(geometry, curve) {
  const { position } = geometry.attributes;
  const midpoints = new Map(), pairs = [], indices = [];
  const edge = (a, b) => {
    if (!curve[a] && !curve[b]) return -1;
    const key = Math.min(a, b) * position.count + Math.max(a, b);
    if (midpoints.has(key)) return midpoints.get(key);
    const id = position.count + pairs.length;
    midpoints.set(key, id);
    pairs.push([a, b]);
    curve.push((curve[a] + curve[b]) / 2);
    return id;
  };
  const src = geometry.index.array;
  for (let i = 0; i < src.length; i += 3) {
    const a = src[i], b = src[i+1], c = src[i+2];
    const ab = edge(a,b), bc = edge(b,c), ca = edge(c,a);
    if (ab < 0 && bc < 0 && ca < 0) indices.push(a,b,c);
    else if (ab < 0) indices.push(a,b,bc, a,bc,ca, ca,bc,c);
    else if (bc < 0) indices.push(b,c,ca, b,ca,ab, ab,ca,a);
    else if (ca < 0) indices.push(c,a,ab, c,ab,bc, bc,ab,b);
    else indices.push(a,ab,ca, b,bc,ab, c,ca,bc, ab,bc,ca);
  }
  // Every portrait vertex uses the same three joint slots. Its weights
  // and its texture coordinates can both be interpolated along the edge.
  for (const [name, attr] of Object.entries(geometry.attributes)) {
    const data = new attr.array.constructor(curve.length * attr.itemSize);
    data.set(attr.array);
    let at = attr.array.length;
    for (const [a, b] of pairs) {
      for (let k = 0; k < attr.itemSize; k++) data[at++] = (attr.getComponent(a, k) + attr.getComponent(b, k)) / 2;
    }
    geometry.setAttribute(name, new BufferAttribute(data, attr.itemSize));
  }

  return indices;
}

function roundProfile(geometry, curve) {
  const indices = subdivide(geometry, curve);
  // Compute the smoothed shape and weights on the welded topology so texture
  // islands don't separate at the back of the head during a turn.
  const keys = new Map(), p = geometry.attributes.position;
  const weld = curve.map((amount, i) => {
    if (!amount) return i;
    const key = [p.getX(i), p.getY(i), p.getZ(i)].map(x => Math.round(x * 1e6)).join(',');
    if (!keys.has(key)) keys.set(key, i);
    return keys.get(key);
  });
  const faces = indices.map(i => weld[i]);
  const count = new Uint16Array(curve.length);
  for (const i of faces) count[i]++;
  // Fair the shape and its bone weights together so the profile stays
  // smooth away from the rest pose. This runs only when the model loads.
  for (const attr of [p, geometry.attributes.skinWeight]) {
    const stride = attr.itemSize, data = attr.array;
    const sum = new Float32Array(data.length);
    for (let pass = 0; pass < 4; pass++) {
      sum.fill(0);
      for (let i = 0; i < faces.length; i++) {
        const a = faces[i], b = faces[i % 3 === 2 ? i-2 : i+1];
        if (!curve[a]) continue;
        for (let k = 0; k < stride; k++) sum[stride*a+k] += data[stride*b+k];
      }
      for (let i = 0; i < curve.length; i++) {
        const j = weld[i];
        if (!curve[i] || !count[j]) continue;
        for (let k = 0; k < stride; k++) {
          const at = stride*i+k;
          data[at] += .66 * curve[i] * (sum[stride*j+k] / count[j] - data[at]);
        }
      }
    }
  }
  const original = geometry.attributes.normal.clone();
  geometry.setIndex(faces);
  geometry.computeVertexNormals();
  geometry.setIndex(indices);
  const n = new Vector3(), fresh = new Vector3();
  const normals = geometry.attributes.normal;
  for (let i = 0; i < curve.length; i++) {
    n.fromBufferAttribute(original, i);
    fresh.fromBufferAttribute(normals, weld[i]);
    n.lerp(fresh, curve[i]).normalize();
    normals.setXYZ(i, n.x, n.y, n.z);
  }
}

export function fitOpeningNeck(body, face, bind) {
  const skin = face.children.find(node => /^(?:JQ_Cast_Skin_|FighterFace)/.test(node.material?.name));
  if (!skin) return;
  fitOpeningBody(body, bind);
  // The eyes and head use the same attributes in the cast GLB.
  const geometry = skin.geometry.clone();
  roundChin(geometry);
  const { position } = geometry.attributes;
  const joints = new Uint8Array(4 * position.count);
  const weights = new Float32Array(4 * position.count);
  const fit = [];

  // Portraits end on a slanted plane. Carry the short side behind the ears
  // further down the nape and round the flared edge inside the collar.
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
    const rear = 1 - ease(z, -.074, -.015);
    const side = 1 - ease(z, .005, .045);
    const depth = -y + .015 * rear;
    const t = ease(depth, -.014 - .031 * rear, .066);
    const amount = ease(depth, .002 - .034 * rear, .063) * side;
    const center = .043 * amount;
    const radius = Math.hypot(x, z + center);
    // In head-local metres the 9.7 cm cranium tapers to a 4.6 cm
    // section at the first intact neck ring.
    const limit = .097 - .051 * t;
    const excess = radius - limit;
    // Blend across the radius limit. A hard clamp leaves a ridge where
    // the portrait's original curve meets the back of the neck.
    const band = .021;
    const loss = Math.max(0, excess) + Math.max(0, band - Math.abs(excess)) ** 2 / (4 * band);
    const scale = 1 - side * ease(depth, -.015 - .045 * rear, .012) * loss / Math.max(radius, .001);
    const follow = side * ease(depth, .003, .067);
    const spine = follow * (.25 + .30 * rear) * ease(depth, .016, .076);
    // Round the mandibular border without moving the mouth. The underside
    // drops away towards the throat, filling the angle beneath the jaw.
    const jaw = ease(-y, .051, .067) * ease(z, .010, .041);
    const throat = .012 * ease(-y, .054, .073) * ease(z, .012, .030) * (1 - ease(z, .028, .059));
    fit[i] = Math.max(1 - ease(z, -.06, -.018), ease(y, .086, .125), amount, jaw);
    const nape = .007 * rear * ease(depth, .001, .048) * (1 - ease(depth, .048, .068));
    const back = (z + center) * scale - center * (1 - amount) - nape;
    position.setXYZ(i, x * scale, y - throat - (.009 + .018 * rear) * follow, back);
    joints.set([54, 53, 4, 0], 4*i);
    weights.set([1 - follow, follow - spine, spine, 0], 4*i);
  }
  geometry.setAttribute('skinIndex', new BufferAttribute(joints, 4));
  geometry.setAttribute('skinWeight', new BufferAttribute(weights, 4));
  roundProfile(geometry, fit);
  // Keep the photographed mesh in its local head coordinates. The bind
  // maps it to the same head, neck and upper spine as the existing body.
  const portrait = new SkinnedMesh(geometry, skin.material);
  portrait.name = skin.name;
  portrait.bind(body.skeleton, bind);
  skin.removeFromParent();
  face.add(portrait);
}

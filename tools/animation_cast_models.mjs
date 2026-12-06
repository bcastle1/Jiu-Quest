// Give one actor a photographed head on their existing animated head joint.
// The wrapper shares the original GLB and face asset as external binary buffers,
// including their untouched animation, skin weights, materials and textures.
import { Matrix4, Vector3 } from 'three';

export function unpackGlb(bytes) {
  const length = bytes.readUInt32LE(12);
  return { doc: JSON.parse(bytes.subarray(20, 20 + length)), offset: 28 + length, bytes };
}

export function jsonGlb(doc) {
  const json = Buffer.from(JSON.stringify(doc));
  const padded = (json.length + 3) & ~3;
  const data = Buffer.alloc(20 + padded, 32);
  data.write('glTF'); data.writeUInt32LE(2, 4); data.writeUInt32LE(data.length, 8);
  data.writeUInt32LE(padded, 12); data.write('JSON', 16); json.copy(data, 20);
  return data;
}

function accessor(source, id, components) {
  const { doc, bytes, offset } = source, a = doc.accessors[id], v = doc.bufferViews[a.bufferView];
  const unit = {5121:1, 5123:2, 5125:4, 5126:4}[a.componentType];
  const start = offset + (v.byteOffset || 0) + (a.byteOffset || 0);
  function get(vertex, axis = 0) {
    const at = start + vertex * (v.byteStride || unit * components) + axis * unit;
    if (a.componentType === 5126) return bytes.readFloatLE(at);
    return bytes.readUIntLE(at, unit);
  }
  return { get, count: a.count, unit };
}

function trimBody(source, body, bone) {
  const { doc } = source, skin = doc.skins[body.skin], joint = skin.joints.indexOf(bone);
  const ib = accessor(source, skin.inverseBindMatrices, 16);
  const local = new Matrix4().fromArray(Array.from({length:16}, (_,i) => ib.get(joint,i)));
  const part = doc.meshes[body.mesh].primitives[0], attr = part.attributes;
  const pos = accessor(source, attr.POSITION, 3), joints = accessor(source, attr.JOINTS_0, 4);
  const weights = accessor(source, attr.WEIGHTS_0, 4), triangles = accessor(source, part.indices, 1);
  const aboveCollar = new Uint8Array(pos.count), point = new Vector3();
  for (let v = 0; v < pos.count; v++) {
    let weight = 0;
    for (let k = 0; k < 4; k++) if (joints.get(v,k) === joint) weight += weights.get(v,k);
    if (weight < 0.025) continue;
    point.set(pos.get(v,0),pos.get(v,1),pos.get(v,2)).applyMatrix4(local);
    aboveCollar[v] = point.y > -0.049 + 0.10 * point.z;
  }
  const output = Buffer.alloc(triangles.count * triangles.unit);
  let count = 0;
  for (let t = 0; t < triangles.count; t += 3) {
    const a = triangles.get(t), b = triangles.get(t+1), c = triangles.get(t+2);
    if (aboveCollar[a] && aboveCollar[b] && aboveCollar[c]) continue;
    for (const index of [a,b,c]) output.writeUIntLE(index, count++ * triangles.unit, triangles.unit);
  }
  if (count === triangles.count || !count) throw Error('The body has no recognizable head/neck boundary.');
  return { bytes:output.subarray(0,count * triangles.unit), count, part };
}

function rolePrefix(role, orbit) {
  if (!['lead','other'].includes(role)) throw Error('Unknown athlete role: '+role);
  return orbit ? (role==='lead' ? 'Upper' : 'Lower') : (role==='lead' ? 'JQ_Attacker_' : 'JQ_Defender_');
}

function fitAthleteSkin(source, doc, body, append) {
  const skin = doc.skins[body.skin];
  const original = accessor(source, skin.inverseBindMatrices, 16);
  const inverseBinds = skin.joints.map((_,i) =>
    new Matrix4().fromArray(Array.from({length:16}, (_,c) => original.get(i,c))));
  const jointIndex = name => {
    const i=skin.joints.findIndex(id => doc.nodes[id].name.toLowerCase().match(new RegExp('(?:^|_)'+name+'$')));
    if (i < 0) throw Error('Missing anatomical landmark: '+name);
    return i;
  };
  const origin = i => new Vector3().setFromMatrixPosition(inverseBinds[i].clone().invert());

  // GLBs use different rest axes. Measure the lateral, vertical and depth
  // directions on this actor before fitting the skin, jacket, pants and belt.
  const left=origin(jointIndex('thigh_l')), right=origin(jointIndex('thigh_r'));
  const knees=origin(jointIndex('calf_l')).lerp(origin(jointIndex('calf_r')),.5);
  const lateral=left.clone().sub(right).normalize();
  const up=left.clone().lerp(right,.5).sub(knees).normalize();
  const depth=new Vector3().crossVectors(lateral,up).normalize();
  up.crossVectors(depth,lateral).normalize();
  const basis=new Matrix4().makeBasis(lateral,up,depth);
  const axesInverse=basis.clone().transpose();

  // Ease the added width from the hips through the waist and upper thighs.
  // Keep the native front/back depth so hands resting on the gi stay visible.
  for (const [name,width] of [
    ['pelvis',1.075], ['spine_01',1.032], ['spine_02',1.012],
    ['thigh_l',1.026], ['thigh_r',1.026],
  ]) {
    const i=jointIndex(name), pivot=origin(i);
    const shape=new Matrix4().makeTranslation(pivot.x,pivot.y,pivot.z)
      .multiply(basis).multiply(new Matrix4().makeScale(width,1,1)).multiply(axesInverse)
      .multiply(new Matrix4().makeTranslation(-pivot.x,-pivot.y,-pivot.z));
    inverseBinds[i].multiply(shape);
  }
  const data=Buffer.alloc(inverseBinds.length*64);
  inverseBinds.forEach((m,i) => m.elements.forEach((v,k) => data.writeFloatLE(v,i*64+k*4)));
  const view=doc.bufferViews.push({buffer:1,byteOffset:append(data),byteLength:data.length})-1;
  skin.inverseBindMatrices=doc.accessors.push({bufferView:view,componentType:5126,count:inverseBinds.length,type:'MAT4'})-1;

  // Authored animations key all three native wrist channels, including scale.
  // This child adds a fixed scale after those channels. Palm and finger joints
  // now move together as a hand around the exact same animated wrist position.
  for (const side of ['l','r']) {
    const i=jointIndex('hand_'+side), wrist=doc.nodes[skin.joints[i]];
    const fitted=doc.nodes.push({name:wrist.name+'_fitted',scale:[.92,.92,.92],children:[...(wrist.children??[])]})-1;
    wrist.children=[fitted];
    skin.joints[i]=fitted;
  }
}

// The selected native head is optional when only the other role's body needs a fit.
export function prepareCast(source, originalUrl, role, orbit = false, fittedRoles = []) {
  const {doc} = source, template = structuredClone(doc), parts = [];
  let length=0, head=null;
  function append(bytes) {
    const pad=(4-length%4)%4;
    if (pad) { parts.push(Buffer.alloc(pad)); length+=pad; }
    const start=length;
    parts.push(bytes);
    length+=bytes.length;
    return start;
  }
  template.buffers=[{uri:originalUrl,byteLength:source.bytes.length}];
  for (const view of template.bufferViews) view.byteOffset = (view.byteOffset || 0) + source.offset;
  if (role != null) {
    const prefix=rolePrefix(role,orbit), body=doc.nodes.find(n => n.name === prefix+'Body');
    head=doc.skins[body.skin].joints.find(i => /(?:^|_)Head$/.test(doc.nodes[i].name));
    if (head===undefined) throw Error('The athlete has no head joint.');
    const trimmed=trimBody(source,body,head);
    const view=template.bufferViews.push({buffer:1,byteOffset:append(trimmed.bytes),byteLength:trimmed.bytes.length,target:34963})-1;
    const indices=template.accessors[trimmed.part.indices];
    template.meshes[body.mesh].primitives[0].indices=template.accessors.push({
      bufferView:view,componentType:indices.componentType,count:trimmed.count,type:'SCALAR',
    })-1;
    for (const n of template.nodes) {
      if (n.name?.startsWith(prefix) && /(?:Hair(?:Crew|Long|Mohawk|Slick|Spikes)|Crew|Slick|Eyes|Brows)$/.test(n.name)) {
        delete n.mesh; delete n.skin;
      }
    }
  }
  for (const fittedRole of new Set(fittedRoles)) {
    const prefix=rolePrefix(fittedRole,orbit);
    fitAthleteSkin(source, template, template.nodes.find(n=>n.name===prefix+'Body'), append);
  }
  if (length) template.buffers.push({uri:'',byteLength:length});
  return { template, head, collar:Buffer.concat(parts,length) };
}

export function fitFace({template,head}, face, faceUrl, collarUrl) {
  const d = structuredClone(template);
  if (d.buffers[1]) d.buffers[1].uri = collarUrl;
  if (face == null && head == null) return jsonGlb(d);
  if (face == null || head == null) throw Error('The cast head must match the prepared actor.');
  const asset = face.doc;
  const buffer = d.buffers.push({uri:faceUrl, byteLength:face.bytes.length}) - 1;
  const bv = d.bufferViews.length, ac = d.accessors.length, images = d.images.length, tex = d.textures.length, mat = d.materials.length;
  for (const view of asset.bufferViews) d.bufferViews.push({...view,buffer,byteOffset:face.offset+(view.byteOffset||0)});
  for (const a of asset.accessors) d.accessors.push({...a,bufferView:bv+a.bufferView});
  for (const i of asset.images) d.images.push({...i,bufferView:bv+i.bufferView});
  for (const t of asset.textures) d.textures.push({source:images+t.source});
  for (const m of asset.materials) {
    const pbr = structuredClone(m.pbrMetallicRoughness);
    pbr.baseColorTexture.index += tex;
    d.materials.push({...m,pbrMetallicRoughness:pbr});
  }
  const primitives = asset.meshes[0].primitives.map(p=>({
    indices:ac+p.indices, material:mat+p.material,
    attributes:Object.fromEntries(Object.entries(p.attributes).map(([k,v])=>[k,ac+v])),
  }));
  const mesh = d.meshes.push({name:'SelectedFighterHead',primitives}) - 1;
  const node = d.nodes.push({name:'SelectedFighterHead',mesh}) - 1;
  (d.nodes[head].children ??= []).push(node);
  return jsonGlb(d);
}

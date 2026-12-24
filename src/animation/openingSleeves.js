import { Bone, DynamicDrawUsage, Matrix4, Skeleton } from 'three';
import { prepareWrists } from '../unreal/wristVolume.js';
import { prepareSleeves } from '../unreal/sleeveBend.js';

function prepareMesh(mesh, body) {
  // Both athletes share the GLB buffers. Bypass GPU skinning only for the
  // vertices posed in rig space at the elbows and wrists.
  const source = mesh.geometry;
  const geometry = mesh.geometry = source.clone();
  const { position, normal, skinIndex, skinWeight } = geometry.attributes;
  const { bones, boneInverses } = mesh.skeleton;
  const skeleton = new Skeleton([...bones, new Bone()], [...boneInverses, new Matrix4()]);
  mesh.bind(skeleton, mesh.bindMatrix);
  position.setUsage(DynamicDrawUsage);
  normal.setUsage(DynamicDrawUsage);
  // Derive the normal map's tangent frame from the bent surface and its UVs.
  geometry.deleteAttribute('tangent');

  const xyz = new Float32Array(position.count * 3);
  const normals = new Float32Array(xyz.length);
  const sleeves = [];
  for (let i = 0, j = 0; i < position.count; i++, j += 3) {
    // glTF uses Y-up metres. The shared jacket solver uses Z-up centimetres.
    xyz[j] = 100 * position.getX(i);
    xyz[j+1] = 100 * position.getZ(i);
    xyz[j+2] = 100 * position.getY(i);
    normals[j] = normal.getX(i);
    normals[j+1] = normal.getZ(i);
    normals[j+2] = normal.getY(i);
    if (!body && Math.abs(xyz[j]) > 16) sleeves.push(i);
  }
  const joints = source.attributes.skinIndex.array, weights = source.attributes.skinWeight.array;
  const wrists = body && prepareWrists(xyz,normals,joints,weights);
  const vertices = body ? wrists.vertices : sleeves;
  for (const i of vertices) {
    skinIndex.setXYZW(i, bones.length, 0, 0, 0);
    skinWeight.setXYZW(i, 1, 0, 0, 0);
  }
  const pose = new Float32Array(bones.length * 12);
  const bend = body ? wrists.pose : prepareSleeves(xyz,normals,source.index.array,joints,weights);
  return strength => {
    skeleton.update();
    const m = skeleton.boneMatrices;
    for (let i = 0, j = 0; j < pose.length; i += 16, j += 12) {
      // Undo the basis and matrix layout conversion used by sync_opening.mjs.
      pose[j] = m[i];    pose[j+1] = m[i+8];  pose[j+2] = m[i+4];  pose[j+3] = 100 * m[i+12];
      pose[j+4] = m[i+2]; pose[j+5] = m[i+10]; pose[j+6] = m[i+6]; pose[j+7] = 100 * m[i+14];
      pose[j+8] = m[i+1]; pose[j+9] = m[i+9];  pose[j+10] = m[i+5]; pose[j+11] = 100 * m[i+13];
    }
    bend(pose, 0, strength);
    for (const i of vertices) {
      const j = 3 * i;
      position.setXYZ(i, xyz[j] / 100, xyz[j+2] / 100, xyz[j+1] / 100);
      normal.setXYZ(i, normals[j], normals[j+2], normals[j+1]);
    }
    position.needsUpdate = normal.needsUpdate = true;
  };
}

export function prepareOpeningSleeves(model) {
  const pair = ['Upper', 'Lower'].map(role => ({
    jacket: prepareMesh(model.getObjectByName(role+'GiJacket'), false),
    body: prepareMesh(model.getObjectByName(role+'Body'), true),
  }));
  return volume => {
    model.updateMatrixWorld(true);
    for (const [actor, { jacket, body }] of pair.entries()) {
      jacket();
      body(volume?.[actor]);
    }
  };
}

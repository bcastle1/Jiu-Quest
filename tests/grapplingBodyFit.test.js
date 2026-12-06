import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Matrix4, Vector3 } from 'three';
import { prepareCast, fitFace, unpackGlb } from '../tools/animation_cast_models.mjs';

const assets = new URL('../public/', import.meta.url);

function readBind(bytes, offset, skinIndex) {
  const values = Array.from({ length:16 }, (_, i) => bytes.readFloatLE(offset + (skinIndex*16+i)*4));
  return new Matrix4().fromArray(values);
}

test('all grappling cast models fit each selected skinned body while retaining the native tracks and heads', async () => {
  const clips = (await readdir(new URL('animations/bjj/', assets)))
    .filter(name => name.endsWith('.glb')).map(name => 'animations/bjj/'+name);
  for (const path of [...clips,'assets/orbit/straight-arm-lock-opening.glb']) {
    const source=unpackGlb(await readFile(new URL(path,assets)));
    const orbit=path.startsWith('assets/orbit');
    for (const selected of [['lead'],['other'],['lead','other']]) {
      const fitted=prepareCast(source,'/original.glb',null,orbit,selected);
      const doc=unpackGlb(fitFace(fitted,null,null,'/body.bin')).doc;
      assert.deepEqual(doc.animations,source.doc.animations,path);
      assert.deepEqual(doc.meshes,source.doc.meshes,path+' keeps the original skinned geometry');
      for (const [index,role] of ['lead','other'].entries()) {
        const before=source.doc.skins[index], after=doc.skins[index], label=path+' '+role;
        if (!selected.includes(role)) {
          assert.deepEqual(after,before,label+' other body');
          continue;
        }
        const a=source.doc.accessors[before.inverseBindMatrices];
        const start=source.offset+(source.doc.bufferViews[a.bufferView].byteOffset||0)+(a.byteOffset||0);
        const modified=doc.accessors[after.inverseBindMatrices], view=doc.bufferViews[modified.bufferView];
        assert.equal(view.buffer,1,label);
        assert.equal(view.byteOffset%4,0,label);
        assert.equal(modified.count,before.joints.length,label);
        const jointPoint = name => {
          const index=before.joints.findIndex(id=>new RegExp('(?:^|_)'+name+'$','i').test(source.doc.nodes[id].name));
          return new Vector3().setFromMatrixPosition(readBind(source.bytes,start,index).invert());
        };
        const hips=jointPoint('thigh_l').lerp(jointPoint('thigh_r'),.5);
        const knees=jointPoint('calf_l').lerp(jointPoint('calf_r'),.5);
        const lateral=jointPoint('thigh_l').sub(jointPoint('thigh_r')).normalize();
        const depth=lateral.clone().cross(hips.sub(knees)).normalize();
        for (const [i,node] of before.joints.entries()) {
          const name=source.doc.nodes[node].name;
          if (/(?:^|_)hand_[lr]$/.test(name)) {
            const helper=doc.nodes[after.joints[i]];
            assert.deepEqual(doc.nodes[node].children,[after.joints[i]],label+' scale around the wrist');
            assert.deepEqual(helper.scale,[.92,.92,.92],label);
            assert.deepEqual(helper.children,source.doc.nodes[node].children,label+' keeps all finger chains attached');
          } else assert.equal(after.joints[i],node,label);
          const original=readBind(source.bytes,start,i), next=readBind(fitted.collar,view.byteOffset,i);
          const shaped=/(?:^|_)(?:pelvis|spine_0[12]|thigh_[lr])$/.test(name);
          if (!shaped) assert.deepEqual(next.elements,original.elements,label+' '+name);
          else {
            // A bind-space radius can change; the animated joint center cannot.
            const bind=original.clone().invert(), pivot=new Vector3().setFromMatrixPosition(bind);
            const change=bind.multiply(next);
            assert.ok(pivot.clone().applyMatrix4(change).distanceTo(pivot)<1e-5,label+' '+name+' pivot');
            assert.ok(change.determinant()>1.01,label+' '+name+' fitted volume');
            const contact=pivot.clone().addScaledVector(depth,.2);
            assert.ok(contact.clone().applyMatrix4(change).distanceTo(contact)<1e-5,label+' '+name+' keeps gi contact depth');
          }
        }
      }
    }
  }
});

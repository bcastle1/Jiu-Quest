import test from 'node:test';
import assert from 'node:assert/strict';
import { unityCastAppearance } from '../src/unreal/animationAppearance.js';
import { castRequest,selectGrooms } from '../public/jiuquest-cast-worker.js';
import { readFile } from 'node:fs/promises';
import { animationCastPath, selectedAnimationFace } from '../src/unreal/animationCast.js';
import { fitFace, prepareCast, unpackGlb } from '../tools/animation_cast_models.mjs';

const asset = async path => unpackGlb(await readFile(new URL('../public/' + path, import.meta.url)));

test('saved Unreal faces follow the player in each role and Classic uses its original model', () => {
  for (const face of ['tuya', 'omari']) {
    assert.equal(selectedAnimationFace({ look: 'unreal', athleteFace: face }), face);
    for (const [side, role] of [['fighter', 'lead'], ['opponent', 'other']]) {
      const base = animationCastPath(face, side);
      assert.ok(base.startsWith('/assets/animation-cast/') && base.endsWith('/' + face + '/' + role));
    }
  }
  assert.equal(selectedAnimationFace({ look: 'unreal' }), 'original');
  for (const old of [{}, { look: 'classic', athleteFace: 'omari' }]) {
    for (const role of ['fighter', 'opponent']) assert.equal(animationCastPath(selectedAnimationFace(old), role), null);
  }
  assert.equal(animationCastPath('unpublished', 'fighter'), null);
});

test('the rival fit follows the opposite athlete for either player role', () => {
  for (const [side, role] of [['fighter', 'lead'], ['opponent', 'other']]) {
    for (const rival of ['tuya', 'vivian', 'aera', 'celeste', 'etta', 'jelena']) {
      assert.ok(animationCastPath('tuya', side, rival).endsWith('/tuya/' + role + '-fitted-rival'));
      assert.ok(animationCastPath(null, side, rival).endsWith('/classic/' + role + '-fitted-rival'));
    }
    const classic = selectedAnimationFace({ look: 'classic', athleteFace: 'tuya' });
    assert.equal(animationCastPath(null, side, classic), null);
    assert.equal(animationCastPath('tuya', side, 'omari'), animationCastPath('tuya', side));
  }
});

const cases = [
  { path: 'animations/bjj/rear_naked_choke.glb', bodies: ['JQ_Attacker_Body', 'JQ_Defender_Body'], orbit: false },
  { path: 'assets/orbit/straight-arm-lock-opening.glb', bodies: ['UpperBody', 'LowerBody'], orbit: true },
];
for (const { path, bodies, orbit } of cases) {
  test(`3D cast retains both performances and changes only the selected player's mesh in ${path}`, async () => {
    const original = await asset(path);
    const source = structuredClone(original.doc);
    const faces = await Promise.all(['tuya', 'omari'].map(id => asset('assets/unreal-athlete/animated-heads/' + id + '.glb')));
    for (const [slot, role] of ['lead', 'other'].entries()) {
      const body = source.nodes.find(node => node.name === bodies[slot]);
      const rival = source.nodes.find(node => node.name === bodies[1 - slot]);
      const head = source.skins[body.skin].joints.find(index => /(?:^|_)Head$/.test(source.nodes[index].name));
      const prepared = prepareCast(original, '/source.glb', role, orbit);
      for (const [faceIndex, face] of faces.entries()) {
        const faceUrl = '/face-' + faceIndex + '.glb';
        const { doc: cast } = unpackGlb(fitFace(prepared, face, faceUrl, '/collar.bin'));
        assert.deepEqual(cast.buffers, [
          { uri: '/source.glb', byteLength: original.bytes.length },
          { uri: '/collar.bin', byteLength: prepared.collar.length },
          { uri: faceUrl, byteLength: face.bytes.length },
        ]);
        assert.deepEqual(cast.animations, source.animations);
        assert.deepEqual(cast.skins, source.skins);
        assert.deepEqual(cast.accessors.slice(0, source.accessors.length), source.accessors);
        // Every original accessor, including positions, skin weights and motion keys,
        // still resolves to exactly the original byte interval in the original GLB.
        assert.deepEqual(cast.bufferViews.slice(0, source.bufferViews.length), source.bufferViews.map(view => ({
          ...view, byteOffset: original.offset + (view.byteOffset ?? 0),
        })));
        assert.deepEqual(cast.meshes[rival.mesh], source.meshes[rival.mesh]);
        assert.deepEqual(cast.meshes[body.mesh].primitives[0].attributes, source.meshes[body.mesh].primitives[0].attributes);
        const prior = source.accessors[source.meshes[body.mesh].primitives[0].indices];
        const trimmed = cast.accessors[cast.meshes[body.mesh].primitives[0].indices];
        assert.ok(trimmed.count > 0 && trimmed.count < prior.count && trimmed.count % 3 === 0);
        const faceNode = cast.nodes.findIndex(node => node.name === 'SelectedFighterHead');
        assert.equal(cast.nodes[faceNode].mesh, cast.meshes.findIndex(mesh => mesh.name === 'SelectedFighterHead'));
        assert.deepEqual(cast.nodes.flatMap((node, i) => node.children?.includes(faceNode) ? [i] : []), [head]);
        const rivalPrefix = orbit ? ['Lower', 'Upper'][slot] : ['JQ_Defender_', 'JQ_Attacker_'][slot];
        source.nodes.forEach((node, i) => {
          if (node.name.startsWith(rivalPrefix)) assert.deepEqual(cast.nodes[i], node);
        });
      }
    }
    assert.deepEqual(original.doc, source, 'creating multiple profiles and both roles leaves the source immutable');
  });
}

test('Unity preserves a native face reference and applies explicit skin color independently to either player', () => {
  const face = {look:'unreal',athleteFace:'mateo'};
  assert.equal(unityCastAppearance(face,true).skinTone,'#905f3a');
  for (const own of [true,false]) {
    assert.equal(unityCastAppearance({...face,athleteSkinTone:'#120805'},own).skinTone,'#563624');
    assert.equal(unityCastAppearance({look:'classic',skinTone:'#f1c49e'},own).skinTone,'#f1c49e');
  }
});

test('only a versioned, explicitly personalized Unity GLB route is adapted', () => {
  const source='/assets/animation-cast/0123456789abcdef/original/other-fitted-rival';
  assert.deepEqual(castRequest(source+'~g1~goatee~moustache/Bjj/armbar.glb'),
    {source:source+'/Bjj/armbar.glb',choices:['goatee','moustache']});
  for (const path of [source+'/Bjj/armbar.glb',source+'~g1~unknown~stubble/Bjj/armbar.glb',
    source+'~g1~goatee~stubble/Bjj/../../app.js','/assets/other/armbar.glb']) assert.equal(castRequest(path),null);
});

test('cast grooms attach to individual head joints and only the face skin receives its selected tone', async () => {
  const source=await asset('animations/bjj/armbar.glb');
  const face=await asset('assets/unreal-athlete/animated-heads/original.glb');
  const decal=await asset('assets/unreal-athlete/facial-hair-geometry/original.glb');
  const classic=await asset('assets/unreal-athlete/facial-hair-geometry/classic.glb');
  for (const role of ['lead','other']) {
    const prepared=prepareCast(source,'/base.glb',role);
    const metadata={id:'original',playerRole:role,layers:[
      {model:decal,url:'/decal.glb',texture:'/original/STYLE.png',classic:false},
      {model:classic,url:'/classic.glb',texture:'/groom/STYLE.png',classic:true},
    ]};
    const base=fitFace(prepared,face,'/face.glb','/collar.bin',metadata);
    const neutral=unpackGlb(base).doc;
    assert.equal(neutral.nodes.some(n=>n.name?.includes('_FacialHair_')),false);
    const bytes=base.buffer.slice(base.byteOffset,base.byteOffset+base.byteLength);
    const selected=unpackGlb(Buffer.from(selectGrooms(bytes,['moustache','goatee']))).doc;
    const [white,blue]=selected.extras.jiuquestFacialHair;
    assert.notEqual(white.joint,blue.joint);
    for (const [layer,style] of [[white,'moustache'],[blue,'goatee']]) {
      const groom=selected.nodes[layer.joint].children.map(i=>selected.nodes[i]).find(n=>n.name.endsWith('_'+style));
      const material=selected.materials[selected.meshes[groom.mesh].primitives[0].material];
      assert.equal(selected.images[selected.textures[material.pbrMetallicRoughness.baseColorTexture.index].source].uri,layer.texture.replace('STYLE',style));
    }
    const head=neutral.meshes.find(m=>m.name==='SelectedFighterHead');
    const textures=head.primitives.map(p=>neutral.materials[p.material]);
    assert.ok(textures[0].name.endsWith('_Skin_Ref_d99b71'));
    assert.equal(textures.at(-1).name,'FighterFace');
    assert.deepEqual(textures[0].pbrMetallicRoughness,textures.at(-1).pbrMetallicRoughness);
  }
});

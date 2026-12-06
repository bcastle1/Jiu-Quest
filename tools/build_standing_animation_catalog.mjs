// Assemble the two neutral camera catalogs only after every selectable artwork exists.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ATHLETE_FACES, ATHLETE_HAIRS, ATHLETE_HAIR_COLORS, athleteHeadKeys } from '../src/unreal/athleteHeadOptions.js';
import feminineFaces from '../src/unreal/feminineBodyFaces.json' with { type: 'json' };
import { loadSharp } from './build_unreal_athlete_heads.mjs';

const [stage, sideLayout, frontLayout, privatePins] = process.argv.slice(2);
assert.ok(stage && sideLayout && frontLayout && privatePins);
const json = async file => JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''));
const sha = content => createHash('sha256').update(content).digest('hex');
const sharp = loadSharp();
const metadata = {}, pins = {}, root = resolve(stage,'public');
let sequence;
async function verify(url, size) {
  if (pins[url]) return;
  assert.ok(url.startsWith('/assets/unreal-positions/standing') && !url.includes('..'));
  const bytes = await readFile(join(root,url));
  const header = await sharp(bytes).metadata();
  assert.ok(header.format==='webp' && header.width>0 && header.height>0,url);
  if (size) assert.deepEqual([header.width,header.height],size,url);
  pins[url]={bytes:bytes.length,sha256:sha(bytes)};
}
for (const layoutFile of [sideLayout,frontLayout]) {
  const layout=await json(layoutFile), camera=layout.camera;
  assert.ok(['side','front'].includes(camera) && !metadata[camera]);
  const [still] = (await import(pathToFileURL(resolve(layout.referenceModule)))).default;
  const sequencePath=still.sourceSequence;
  sequence ??= sequencePath;
  assert.deepEqual([sequencePath,layout.sequence,still.camera,still.width,still.height],[sequence,sequence,camera,1620,1080]);
  const folder='/assets/unreal-positions/'+(camera==='side'?'standing':'standing-front');
  const hairstyles=await json(join(stage,'src/unreal',camera==='side'?'standingHairstyles.json':'standingFrontHairstyles.json'));
  const cuts=layout.headCuts;
  const view={folder,headBoxes:layout.headBoxes,headCuts:cuts,otherMask:folder+'/other-mask.webp'};
  if(camera==='front') {
    view.hairstyles=hairstyles;
    view.still={position:still.position,families:still.families,width:still.width,height:still.height,camera,sourceSequence:sequence,layers:still.layers};
  }
  await verify(view.otherMask,[1620,1080]);
  for (const [name,url] of Object.entries(still.layers)) {
    await verify(url,[1620,1080]);
    assert.equal(pins[url].sha256,still.files[name].sha256,url);
  }
  for (const role of ['lead','other']) {
    for(const face of ATHLETE_FACES) {
      if (face.portrait) {
        for (const type of ['hair-bases','presets']) {
          for(const part of ['base','jacket']) {
            await verify(`${folder}/${type}/${face.id}/${role}-${part}.webp`,[1620,1080]);
            if(feminineFaces.includes(face.id)) await verify(`${folder}/feminine/${type}/${face.id}/${role}-${part}.webp`,[1620,1080]);
          }
        }
      }
      for (const style of ATHLETE_HAIRS.filter(h=>h.id!=='shaved')) {
        const box=hairstyles.boxes[role]?.[face.id]?.[style.id];
        assert.ok(box && box.every(Number.isFinite) && box[2]>0 && box[3]>0, [role,face.id,style.id].join('/'));
        const sub=hairstyles.fitted.includes(style.id) ? `fitted/${face.id}/` : '';
        for(const color of ['groom',...ATHLETE_HAIR_COLORS.map(c=>c.id)]) await verify(`${folder}/hairstyles/${role}/${sub}${style.id}-${color}.webp`);
      }
      const expected = face.portrait ? [face.id+'-shaved',face.id+'-natural',face.id+'-groom'] :
        [...new Set(athleteHeadKeys().filter(key=>key.split('/')[0]===face.id).map(key=>{
          const [id,hair,,beard]=key.split('/');return [id,hair,beard].join('-');
        })),...['fringe','skin-fade','coily-fade','coil-buzz'].map(style=>face.id+'-'+style+'-groom')];
      for(const key of expected) {
        const box=cuts[role][key];
        assert.ok(box && box.every(Number.isInteger) && box[2]>0 && box[3]>0);
        await verify(`${folder}/head-masks/${role}/${key}.webp`,box.slice(2));
      }
    }
    for (const name of ['pants','belt']) await verify(`${folder}/feminine/${role}-${name}.webp`,[1620,1080]);
    for (const name of ['base','jacket']) await verify(`${folder}/heads/${role}-${name}-dean.webp`,[1620,1080]);
    for (const key of athleteHeadKeys()) {
      if(key==='original/fringe/black/none' || key==='dean/coil-buzz/black/stubble') continue;
      await verify(`${folder}/heads/${role}-${key.replaceAll('/','-')}.webp`,layout.headBoxes[role].slice(2));
    }
  }
  const registrationRoot = dirname(layoutFile);
  const legacy = await json(join(registrationRoot,'donors.json'));
  assert.equal(legacy.standingRender.sequence,sequence);
  assert.equal(legacy.standingRender.camera,camera);
  const legacySources = {};
  for (const source of legacy.standing.variants) {
    const key = [source.face,source.hair,source.hairColor,source.beard].join('/');
    assert.equal(legacySources[key],undefined,key);
    assert.match(source.sha256,/^[a-f0-9]{64}$/);
    legacySources[key] = source.sha256;
  }
  assert.deepEqual(Object.keys(legacySources).sort(),athleteHeadKeys().sort());
  const presetPins = {
    sequence, recipeSha256:layout.recipeSha256, nativeRecipeSha256:layout.nativeRecipeSha256,
    commonLayers:Object.fromEntries(Object.entries(still.layers).map(([key,url])=>[key,pins[url].sha256])),
    legacySources, nativeGrooms:{}, faces:{}, sampling:{},
  };
  for (const hash of [presetPins.recipeSha256,presetPins.nativeRecipeSha256]) assert.match(hash,/^[a-f0-9]{64}$/);
  for (const face of ATHLETE_FACES.filter(item=>item.portrait)) {
    const states = presetPins.faces[face.id] = {lead:{},other:{}};
    for (const [kind,directory] of [['natural','presets'],['hairless','hair-bases']]) {
      const receipt = await json(join(layout.presetReceipts[kind],face.id+'.json'));
      assert.equal(receipt.face,face.id);
      if (kind==='natural') {
        const native=await json(join(layout.nativeCaptureRoot,receipt.run,'report.json'));
        assert.equal(native.spec.sequence,sequence);
        const materialPass = name => native.outputs.find(output =>
          output.camera===camera && output.frame===0 && output.pass===face.id+'__'+name);
        const guide = materialPass('hair-guide');
        assert.match(guide?.sha256 ?? '',/^[a-f0-9]{64}$/);
        const groom = {groom:native.donors[face.id].grooms.Hair.groom,guidePng:guide.sha256};
        assert.ok(groom.groom.startsWith('/MetaHumanCharacter/'));
        if (['vivian','walter'].includes(face.id)) {
          groom.scalpPng = materialPass('native-scalp')?.sha256;
          assert.match(groom.scalpPng ?? '',/^[a-f0-9]{64}$/);
        }
        presetPins.nativeGrooms[face.id] = groom;
        const readbacks=native.captures.filter(row=>row.camera===camera).map(row=>row.mrqReport.renderSettingsReadback);
        assert.ok(readbacks.length>=9);
        const settings={spatial:native.spec.spatialSamples,temporal:1,engineWarmup:native.spec.engineWarmUp,renderWarmup:native.spec.renderWarmUp};
        for(const entry of readbacks) for(const [key,value] of Object.entries(settings)) assert.equal(entry[key],value);
        presetPins.sampling[face.id]=settings;
      }
      for (const role of ['lead','other']) {
        const source = receipt.roles[role];
        const record = {blackPng:source.dark,whitePng:source.light,baseWebp:source.base,jacketWebp:source.jacket};
        if (kind==='natural') record.hairMattePng = source.collar.matteSha256;
        for (const hash of Object.values(record)) assert.match(hash,/^[a-f0-9]{64}$/);
        for (const type of ['base','jacket']) {
          assert.equal(record[type+'Webp'],pins[folder+'/'+directory+'/'+face.id+'/'+role+'-'+type+'.webp'].sha256);
        }
        states[role][kind] = record;
      }
    }
  }
  const pinFile = camera==='side'?'athletePresetStanding.pins.json':'athletePresetStandingFront.pins.json';
  await writeFile(join(stage,'src/unreal',pinFile), JSON.stringify(presetPins,null,2)+'\n');
  metadata[camera]=view;
}
await writeFile(join(stage,'src/unreal/standingAnimationArt.json'),JSON.stringify(metadata)+'\n');
await writeFile(privatePins,JSON.stringify({sequence,files:pins},null,2)+'\n');
console.log('Verified '+Object.keys(pins).length+' camera-specific standing assets in both neutral roles');

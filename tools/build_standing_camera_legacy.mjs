// Build the registered front-camera Dean body layers and 74 Standard/Dean head variants.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { athleteHeadKeys, athleteHeadKey, athleteFace } from '../src/unreal/athleteHeadOptions.js';
import { giLight, loadSharp } from './build_unreal_athlete_heads.mjs';
import { headPicture } from './unreal_athlete_head_picture.mjs';
import { fitStandingPresetCollar, loadStandingCollarPhotograph } from './fit_standing_preset_collar.mjs';

const [layoutFile, referenceFile, stage, output, ...captures] = process.argv.slice(2);
assert.ok(layoutFile && referenceFile && stage && output && captures.length);
const json = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/,''));
const sha = data => createHash('sha256').update(data).digest('hex');
const layout = await json(layoutFile);
const view = layout.camera;
assert.equal(view, 'front');
const [reference] = (await import(pathToFileURL(resolve(referenceFile)))).default;
assert.equal(reference.camera, view);
assert.equal(reference.sourceSequence, layout.sequence);
const [left,top,width,height] = layout.sceneCrop;
const size = {width: reference.width, height: reference.height, channels: 3};
const sharp = loadSharp();
const native = new Map();
for (const directory of captures) {
  const [result, report] = await Promise.all(['job-result.json','report.json'].map(name => json(join(directory, name))));
  assert.ok(result.ok && report.status === 'complete' && report.job === 'fc_pair');
  assert.equal(report.spec.sequence, layout.sequence);
  assert.deepEqual(report.spec.frames, [0]);
  assert.deepEqual(report.spec.cameras[view], {position:[320,420,145],aim:[0,24,90]});
  for (const entry of result.outputs.filter(entry => entry.camera === view)) {
    const shot = report.outputs.find(row => row.camera === view && row.pass === entry.pass);
    assert.deepEqual([entry.frame,entry.width,entry.height,entry.set], [0,2560,1440,'dojo_tatami']);
    assert.ok(shot.sameFrozenGeometry && shot.sha256 === entry.sha256 && basename(entry.file) === entry.file);
    const file=join(directory,entry.file);
    const bytes=await readFile(file);
    assert.ok(bytes.length === entry.bytes && sha(bytes) === entry.sha256);
    assert.ok(!native.has(entry.pass), 'Duplicate native head pass ' + entry.pass);
    native.set(entry.pass,{file,sha256:entry.sha256,bytes:entry.bytes});
  }
}
async function region(entry, box) {
  assert.ok(entry?.file, 'Missing frame');
  // libvips performs the first native crop and scale before extracting the small head.
  const pixels = await sharp(entry.file).extract({left,top,width,height}).resize(size.width,size.height)
    .removeAlpha().raw().toBuffer();
  if (!box) return { ...size, data: pixels };
  const [x,y,w,h]=box;
  const data=await sharp(pixels,{raw:size}).extract({left:x,top:y,width:w,height:h}).raw().toBuffer();
  return {width:w,height:h,data};
}
const keys=athleteHeadKeys();
const variants=keys.filter(key => native.has(key.replaceAll('/','__'))).map(key=>{
  const [face,hair,hairColor,beard]=key.split('/');
  return {face,hair,hairColor,beard,...native.get(key.replaceAll('/','__'))};
});
await mkdir(output,{recursive:true});
await writeFile(join(output,'heads.json'),JSON.stringify({
  standingRender:{sequence:layout.sequence,camera:view,frame:0,set:'dojo_tatami'},
  standing:{size:[2560,1440],variants}
},null,2)+'\n');
const folder=join(stage,'public/assets/unreal-positions/standing-front/heads');
await mkdir(folder,{recursive:true});
const pins={};
const collars={lead:{},other:{}};
const commonBase=await sharp(join(stage,'public',reference.layers.base)).removeAlpha().raw().toBuffer();
async function encode(name,pixels,w,h,channels,quality) {
  const bytes=await sharp(pixels,{raw:{width:w,height:h,channels}}).webp({quality,alphaQuality:100,effort:6}).toBuffer();
  await writeFile(join(folder,name+'.webp'),bytes);
  pins[name]={sha256:sha(bytes),bytes:bytes.length};
}
for (const role of ['lead','other']) {
  const box=layout.headBoxes[role];
  const collarMasks={};
  const common=await sharp(join(stage,'public',reference.layers[role+'Jacket'])).removeAlpha().raw().toBuffer();
  const deanDark=native.get('mixed__'+role+'-dean'), deanWhite=native.get('mixedwhite__'+role+'-dean');
  if (deanDark && deanWhite) {
    const [black,white]=await Promise.all([region(deanDark),region(deanWhite)]);
    const nativeLight=giLight(white,black);
    const jacket=Buffer.from(common);
    const [x,y,w,h]=box;
    for (let row=Math.max(0,y-15);row<Math.min(size.height,y+h+88);row++) {
      for (let column=Math.max(0,x-66);column<Math.min(size.width,x+w+66);column++) {
        const fade=Math.min(1,(row-y+15)/12,(y+h+88-row)/12,(column-x+66)/12,(x+w+66-column)/12);
        const i=(row*size.width+column)*3;
        for(let c=i;c<i+3;c++) jacket[c]=Math.round(common[c]+fade*(nativeLight.data[c]-common[c]));
      }
    }
    const patches=layout.deanClothFile ? await json(layout.deanClothFile) : null;
    const photograph=patches ? await loadStandingCollarPhotograph(patches[role],deanDark.sha256,deanWhite.sha256,sharp) : null;
    const corrected=fitStandingPresetCollar({role,width:size.width,base:black.data,jacket,cleanBase:black.data,
      cleanJacket:jacket,commonBase,commonJacket:common,registration:(layout.deanCollars ?? layout.collars)[role],photograph});
    collarMasks.dean=corrected.mask;
    await encode(role+'-base-dean',corrected.base,size.width,size.height,3,90);
    await encode(role+'-jacket-dean',corrected.jacket,size.width,size.height,3,96);
  }
  const standardDark=native.get('ref__base'),standardWhite=native.get('ref__'+role+'-gi-white');
  if (standardDark && standardWhite) {
    const [black,white]=await Promise.all([region(standardDark),region(standardWhite)]);
    const jacket=giLight(white,black).data;
    collarMasks.original=fitStandingPresetCollar({role,width:size.width,base:black.data,jacket,
      cleanBase:black.data,cleanJacket:jacket,commonBase,commonJacket:common,registration:layout.collars[role]}).mask;
  }
  for(const [face,mask] of Object.entries(collarMasks)) {
    if (!mask.data.some(value=>value)) continue;
    const file=role+'-'+face+'-collar.png';
    const bytes=await sharp(mask.data,{raw:{width:mask.width,height:mask.height,channels:1}}).png().toBuffer();
    await writeFile(join(output,file),bytes);
    collars[role][face]={file,box:mask.box,sha256:sha(bytes)};
  }
  const steady = new Map();
  for(const variant of variants) {
    const key=[variant.face,variant.hair,variant.hairColor,variant.beard].join('/');
    const baseKey=athleteHeadKey({face:variant.face,...athleteFace(variant.face).base});
    if (key===baseKey || !native.has(baseKey.replaceAll('/','__'))) continue;
    if (!steady.has(variant.face)) steady.set(variant.face,await region(native.get(baseKey.replaceAll('/','__')),box));
    const picture=headPicture(await region(variant,box),steady.get(variant.face));
    assert.ok(!picture?.touchesEdge, 'Native '+view+' '+role+' '+key+' exceeds its head box');
    const mask=collarMasks[variant.face];
    if (picture && mask) {
      const [left,top]=box, [mx,my,w,h]=mask.box;
      for(let y=Math.max(0,my-top);y<Math.min(box[3],my+h-top);y++) {
        for(let x=Math.max(0,mx-left);x<Math.min(box[2],mx+w-left);x++) {
          const a=(y*box[2]+x)*4+3;
          picture.data[a]=Math.round(picture.data[a]*(1-mask.data[(y+top-my)*w+x+left-mx]/255));
        }
      }
    }
    // Beard stubble or a close tint can be fully hidden on the rear-facing
    // actor. The authenticated variant still has its own transparent overlay.
    const name = role+'-'+key.replaceAll('/','-');
    await encode(name,picture?.data ?? Buffer.alloc(box[2]*box[3]*4),box[2],box[3],4,94);
    if (!picture) pins[name].hiddenFromCamera = true;
  }
}
await writeFile(join(output,'files.json'),JSON.stringify(pins,null,2)+'\n');
await writeFile(join(output,'collars.json'),JSON.stringify(collars,null,2)+'\n');
console.log('Registered '+variants.length+' of '+keys.length+' native head variants for '+view+'; '+Object.keys(pins).length+' layers.');

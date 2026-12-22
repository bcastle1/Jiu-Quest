import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import { standingMotionShots } from '../src/unreal/standingMotion.data.js';
import retired from '../tools/retired_stance.json' with { type: 'json' };
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';

const sharp = loadSharp();
const asset = path => new URL('../public' + path, import.meta.url);
const rgba = path => sharp(fileURLToPath(asset(path))).ensureAlpha().raw().toBuffer({resolveWithObject:true});

test('each moving wardrobe packs the six original garment lights into a fingerprinted, bounded atlas', async () => {
  const poses = [...standingMotionShots,retired.shot].filter(shot=>shot.keys?.length>1).flatMap(shot=>shot.keys);
  const wardrobes = [...new Map(poses.filter(pose=>pose.wardrobe).map(pose=>[pose.wardrobe.base,pose.wardrobe])).values()];
  assert.ok(wardrobes.length >= 24);
  for (const {garmentAtlas:atlas,layers} of wardrobes) {
    const buffer = await readFile(asset(atlas.url));
    const hash = createHash('sha256').update(buffer).digest('hex').slice(0,12);
    assert.ok(atlas.url.endsWith('-'+hash+'.webp'));
    const {width,height} = await sharp(buffer).metadata();
    assert.deepEqual(Object.keys(atlas.parts).sort(),Object.keys(layers).sort());
    const boxes = Object.values(atlas.parts).flat();
    for (const [i,[sx,sy,x,y,w,h]] of boxes.entries()) {
      assert.ok([sx,sy,x,y,w,h].every(Number.isInteger));
      assert.ok(sx>=0 && sy>=0 && x>=0 && y>=0 && w>0 && h>0);
      assert.ok(sx+w<=width && sy+h<=height && x+w<=1620 && y+h<=1080);
      for(const [u,v,,,rw,rh] of boxes.slice(0,i)) {
        assert.ok(sx+w<=u || u+rw<=sx || sy+h<=v || v+rh<=sy,'tints occupy disjoint patches in the packed photo');
      }
    }
  }
});

test('the greeting contact pose retains every visible RGB garment value for both saved actors', async () => {
  const shot = standingMotionShots.find(row=>row.moveId==='match_greeting');
  const {wardrobe} = shot.keys.find(row=>row.sourceFrame===45);
  const {garmentAtlas:atlas} = wardrobe;
  const [sheet,body] = await Promise.all([rgba(atlas.url),rgba(wardrobe.subjectMatte)]);
  const {width,height} = body.info;
  const visible = new Uint8Array(width*height);
  for(let i=0;i<visible.length;i++) visible[i]=body.data[i*4+3];
  for(const part of Object.values(wardrobe.bodyRoles)) {
    const mask=await rgba(part.url), [x,y,w,h]=part.box;
    for(let row=0;row<h;row++) for(let col=0;col<w;col++) {
      const dst=(y+row)*width+x+col;
      visible[dst] ||= mask.data[(row*w+col)*4+3];
    }
  }
  for(const [name,url] of Object.entries(wardrobe.layers)) {
    const source=await rgba(url);
    const restored=new Uint8ClampedArray(width*height*3);
    for(const [sx,sy,x,y,w,h] of atlas.parts[name]) {
      for(let row=0;row<h;row++) for(let col=0;col<w;col++) {
        const src=((sy+row)*sheet.info.width+sx+col)*4;
        const dst=((y+row)*width+x+col)*3;
        for(let c=0;c<3;c++) restored[dst+c]+=sheet.data[src+c];
      }
    }
    let mismatches=0,lit=0;
    for(let i=0;i<visible.length;i++) {
      if(!visible[i])continue;
      for(let c=0;c<3;c++) {
        const wanted=source.data[i*4+c];
        if(wanted!==restored[i*3+c])mismatches++;
        if(wanted>16)lit++;
      }
    }
    assert.equal(mismatches,0,name+' reproduces the complete native illumination at every visible pixel');
    assert.ok(lit>50,name+' includes native cloth');
  }
});

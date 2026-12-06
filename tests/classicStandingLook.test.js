import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { classicStandingHairBox, standingSourceFighter } from '../src/unreal/classicStanceLook.js';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import { findUnrealPositionStill } from '../src/unreal/positionStills.js';

test('standing plates leave Unreal fighters intact and keep every saved Classic feature for composition', () => {
  const classic = { id:'rival', gender:'girl', skinTone:'#6f432f', hairStyle:'storm tail', hairColor:'#b24b45',
    giTop:'#081543', giPants:'#ebcc84', emblem:'mountain' };
  for (const fighter of [classic,{...classic,look:'classic'}]) {
    const {look,athleteFace,athleteHair,athleteHairColor,athleteBeard,athleteHairStyled,...saved} = standingSourceFighter(fighter);
    assert.deepEqual(saved,classic);
    assert.deepEqual([look,athleteFace,athleteHair,athleteHairColor,athleteBeard,athleteHairStyled],
      ['unreal','original','shaved','black','none',true]);
  }
  const unreal = { ...classic, look:'unreal', athleteFace:'isaiah', athleteHair:'shaved' };
  assert.equal(standingSourceFighter(unreal),unreal);
});

test('the front-facing Classic masculine face preserves its authored eyes, nose and chin', async () => {
  const sharp=loadSharp();
  const file=name=>fileURLToPath(new URL('../public/assets/arena/'+name,import.meta.url));
  const original=await sharp(file('base/side-control.png')).extract({left:736,top:30,width:128,height:139}).removeAlpha().raw().toBuffer();
  const {data,info}=await sharp(file('hair/front-boy.webp')).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  assert.deepEqual([info.width,info.height,info.channels],[128,139,4]);
  assert.equal(data[3],0);
  for (const [x,y] of [[41,53],[86,53],[63,80],[63,130]]) {
    const i=y*128+x;
    assert.deepEqual([...data.subarray(4*i,4*i+4)],[...original.subarray(3*i,3*i+3),255]);
  }
});

test('the Classic hairstyle crop keeps the crest, side strands and nape for each selected cut', async () => {
  const assets = new URL('../public/assets/', import.meta.url);
  const json = async path => JSON.parse(await readFile(new URL(path, assets)));
  const [layout, profile, front] = await Promise.all([json('unreal-positions/standing/classic/layout.json'),
    json('arena/hair/atlas-layout.json'), json('arena/hair/front-atlas-layout.json')]);
  for (const camera of ['side','front']) for (const role of ['lead','other']) {
    const fit = layout[camera][role];
    for (const [name,hair] of Object.entries((fit.view === 'profile' ? profile.hair : front).styles)) {
      const [x,y,width,height] = classicStandingHairBox(fit,hair);
      const contains = (u,v) => u >= x && u < x+width && v >= y && v < y+height;
      const [sx,sy,w,h] = hair.crop;
      const scale = fit.skullWidth/hair.skullWidth;
      for (const u of [sx,sx+w]) for (const v of [sy,sy+h]) {
        const dx = (u-hair.crown[0])*scale*fit.facing, dy = (v-hair.crown[1])*scale*fit.hairHeight;
        const angle = fit.angle+Math.atan2(dy,dx), distance = Math.hypot(dx,dy);
        assert.ok(contains(fit.crown[0]+distance*Math.cos(angle),fit.crown[1]+distance*Math.sin(angle)),
          `${camera} ${role} ${name} includes its complete rotated atlas sprite`);
      }
      if (fit.rear) {
        const [crownX,crownY,,length,napeX] = fit.rear;
        assert.ok(contains(crownX,crownY) && contains(napeX,crownY+length), `${name} reaches the rear hairline`);
      }
    }
  }
});

test('Classic standing uses the registered skin, light, visible face and body for each camera and role', async () => {
  const sharp = loadSharp();
  const assets = new URL('../public/assets/', import.meta.url);
  const masks = new URL('unreal-positions/standing/classic/', assets);
  const layout = JSON.parse(await readFile(new URL('layout.json', masks)));
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.deepEqual([layout.width, layout.height, layout.maskVersion], [1620,1080,1]);
  assert.equal(layout.sequence, findUnrealPositionStill('standing').sourceSequence);
  assert.equal(layout.sources.side.wardrobeReceipt, layout.sources.front.wardrobeReceipt);
  assert.notEqual(layout.sources.side.bald, layout.sources.front.bald);
  const collar = {
    side:{ lead:[[544,269],[555,256],[601,267]], other:[[1067,248],[1030,226]] },
    front:{ lead:[[696,332],[696,314]], other:[[1002,303],[991,293]] },
  };
  for (const camera of ['side','front']) {
    const { bald, wardrobeReceipt, bodyMasks, visibleGi } = layout.sources[camera];
    assert.match(bald, /^[a-f0-9]{64}$/);
    assert.match(wardrobeReceipt, /^[a-f0-9]{64}$/);
    assert.ok(['black','lead','other'].every(pass=>/^[a-f0-9]{64}$/.test(visibleGi[pass])));
    for (const role of ['lead','other']) {
      const label = camera+' '+role;
      const fit = layout[camera][role];
      assert.equal(fit.view, camera === 'side' ? 'profile' : role === 'lead' ? 'rear' : 'front');
      const source = await readFile(new URL('stance-motion/room/'+camera+'-'+role+'-body.webp', assets));
      assert.equal(digest(source), bodyMasks[role], label+' native body ownership');
      const ownership = await sharp(source).extractChannel('alpha').raw().toBuffer();
      const bytes = await readFile(new URL(camera+'-'+role+'.webp', masks));
      assert.equal(digest(bytes), fit.maskSha256, label+' fitted skin');
      const { info, data } = await sharp(bytes).ensureAlpha().raw().toBuffer({resolveWithObject:true});
      const [left,top,width,height] = fit.box;
      assert.deepEqual([info.width,info.height],[width,height]);
      for (const [x,y] of collar[camera][role]) {
        const i = ((y-top)*width+x-left)*4;
        assert.ok(data[i+3] <= 128, `${label} keeps skin tint off the photographed collar at ${x},${y}`);
      }
      assert.ok(left >= 0 && top >= 0 && left+width <= 1620 && top+height <= 1080);
      assert.ok(fit.skullWidth > 35 && fit.skullWidth < 240);
      for (const [x,y] of [fit.crown,...fit.facePoints]) {
        assert.ok(x >= left && x < left+width && y >= top && y < top+height, label+' registered facial anchor');
      }
      const exposure = new Set();
      let skin = 0, features = 0, outside = 0, floorTint = 0;
      for (let i=0; i<data.length; i+=4) {
        if (data[i+3] > 230) {
          skin++;
          exposure.add(data[i]);
          if (data[i+1] > 128) features++;
        } else if (data[i+3] === 0) {
          outside++;
        }
        const pixel = i/4, sceneY = top+Math.floor(pixel/width);
        if (sceneY >= 720 && data[i+3] > 138 && !ownership[sceneY*1620+left+pixel%width]) floorTint++;
      }
      assert.ok(exposure.size > 60, label+' native lighting shades');
      assert.ok(features > 500 && skin > features && outside > skin, label+' separate face, body and clear background');
      assert.equal(floorTint, 0, label+' changes the bare feet while preserving their floor shadows');
    }
  }
});

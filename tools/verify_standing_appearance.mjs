import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadSharp } from './build_unreal_athlete_heads.mjs';
import { enableFullCurriculum } from './full_curriculum_fixture.mjs';
import { chooseOpponent } from './arena_opponent.mjs';
import { canvasFrame, greetingFrames, stanceStage, verifyGreetingFloor } from './standing_animation_browser.mjs';
import { UNREAL_STANCES } from '../src/unreal/stances.js';
import { unrealClipViews } from '../src/unreal/techniqueClips.js';
import { findStandingMotion } from '../src/unreal/standingMotion.js';
import { standingAnimationAppearance, standingHeadCut } from '../src/unreal/standingAnimationAppearance.js';

const roles = ['lead', 'other'];
const cameras = ['side', 'front'];
const greetingSamples = [7,24,45,60,80];
const white = '#f8fbff', black = '#151922', red = '#b61f2b', green = '#1d7d68';
const player = {
  id: 'saved-athlete', name: 'Saved Athlete', look: 'unreal', stance: 'wrestling stance',
  athleteFace: 'celeste', athleteHair: 'braided-updo', athleteHairColor: 'brown',
  athleteHairStyled: true, giTop: white, giPants: black,
};
const rival = {
  id: 'npc-ryu', name: 'Saved Rival', look: 'unreal', stance: 'wrestling stance',
  athleteFace: 'isaiah', athleteHair: 'twisted-braids', athleteHairColor: 'blond',
  athleteHairStyled: true, giTop: '#112a58', giPants: white,
};
// The player switched to Classic after editing an Unreal face. The rival
// predates the look picker and has no stored Unreal fields.
const oldAppearance = {
  gender: 'girl', skinTone: '#a86b4d', hairStyle: 'mohawk', hairColor: '#d7c09a', emblem: 'none',
};
const classicPlayer = { ...player, ...oldAppearance, look: 'classic' };
const oldRival = {
  id: rival.id, name: rival.name, stance: rival.stance, giTop: rival.giTop, giPants: rival.giPants,
  ...oldAppearance,
};
const variants = {
  saved: [player,rival],
  leadHair: [{ ...player, athleteHair:'shaved' },rival],
  otherHair: [player,{ ...rival, athleteHair:'shaved' }],
  leadJacket: [{ ...player, giTop:red },rival],
  otherPants: [player,{ ...rival, giPants:green }],
  leadBody: [{ ...player, athleteFace:'isaiah', athleteHair:'shaved' },rival],
  otherFace: [player,{ ...rival, athleteFace:'jelena' }],
  classic: [classicPlayer,rival],
  classicHair: [{ ...classicPlayer, hairStyle:'bald' },rival],
  classicSkin: [{ ...classicPlayer, skinTone:'#6f432f' },rival],
  classicRival: [player,oldRival],
  bothClassic: [classicPlayer,oldRival],
  classicRivalHair: [player,{ ...oldRival, hairStyle:'bald' }],
  classicRivalFace: [player,{ ...oldRival, gender:'non-binary' }],
};

async function savedPair(page, seeds) {
  const pair = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('jiuquest:v1'));
    return [state.fighters.find(f=>f.id===state.selectedFighterId), state.npcs.find(n=>n.id===state.selectedOpponentId)];
  });
  for (const [index, seed] of seeds.entries()) {
    const saved = pair[index];
    assert.deepEqual([saved.id, saved.look, saved.giTop, saved.giPants], [seed.id, 'unreal', seed.giTop, seed.giPants]);
    if (seed.look === 'unreal') continue;
    assert.deepEqual([saved.athleteFace, saved.athleteHair, saved.athleteHairColor, saved.athleteSkinTone, saved.emblem],
      [seed.gender === 'girl' ? 'tuya' : 'original', seed.hairStyle === 'bald' ? 'shaved' : 'swept-up',
        'blond', seed.skinTone, seed.emblem], seed.name+' keeps the closest Unreal appearance');
  }
  return pair;
}

// Scene-space regions cover the two independently rendered characters, with
// floor below their feet and clear backdrop above/beside their silhouettes.
// All pixels are sampled from the public, composited animation canvas.
const ranges = {
  side: { lead:[.04,.07,.49,.94], other:[.51,.07,.96,.94], floor:[.0,.974,1,1] },
  front:{ lead:[.14,.14,.48,.94], other:[.535,.10,.85,.84], floor:[.0,.98,1,1] },
};

function sampleBox(shot, points, pad) {
  const [x,y,w,h] = shot.crop;
  const projected = points.map(([px,py])=>[(x+px*w/shot.width)/2560,(y+py*h/shot.height)/1440]);
  const xs = projected.map(p=>p[0]), ys = projected.map(p=>p[1]);
  return [Math.max(0,Math.min(...xs)-pad),Math.max(0,Math.min(...ys)-pad),
    Math.min(1,Math.max(...xs)+pad),Math.min(1,Math.max(...ys)+pad)];
}

function corners([x,y,w,h]) { return [[x,y],[x+w,y],[x+w,y+h],[x,y+h]]; }

// All named stances have their own native registration. The player and the
// rival retain their identities even when the rival is the one doing the move.
async function namedFrames(page, sharp, pair, migrated, receipts) {
  const result = {};
  const select = name => page.getByRole('radio',{name,exact:true}).check();
  const stage = page.locator('.mat-window '+stanceStage);
  for (const actor of ['fighter','opponent']) {
    for (const stance of UNREAL_STANCES.filter(item=>item.id!=='wrestling')) {
      const offered = unrealClipViews(stance.loopMoveId,actor);
      const views = migrated ? offered.filter(v=>v.moveId==='stance_sambo' &&
        v.camera===(actor==='fighter'?'front':'side')) : offered;
      if (!views.length) continue;
      if (actor==='opponent') {
        await select('Wrestling Stance');
        await chooseOpponent(page, 'rival-' + stance.id);
      } else { await select(stance.label); }
      for (const {moveId,camera} of views) {
        const shot = findStandingMotion(moveId,actor,camera);
        assert.ok(shot, actor+' '+moveId+' '+camera+' has a published personal animation');
        await page.locator('.mat-window [data-kind="stance"][data-move="'+moveId+'"]').waitFor();
        if (offered.length>1) await stage.getByRole('button',{name:camera==='side'?'Side':'Front',exact:true}).click();
        if (await stage.getByRole('button',{name:'Play',exact:true}).isVisible()) {
          await stage.getByRole('button',{name:'Play',exact:true}).click();
        }
        const frame = await canvasFrame(page,'.mat-window',camera,14);
        const key = [moveId,actor,camera].join('/');
        const pose = shot.keys?.findLast(p=>p.startFrame<=14) ?? shot;
        const wardrobe = pose.wardrobe ?? shot.wardrobe;
        const proof = receipts[moveId+'/'+actor+'-'+camera];
        const displacement = Math.min(.12,.025+proof.maxOffsetPixels/Math.min(shot.width,shot.height));
        const space = {...shot,crop:pose.sourceCrop ?? pose.crop ?? shot.crop};
        const regions = {};
        for (const [index,role] of roles.entries()) {
          const slot = wardrobe.headSlots[role];
          const [a,b,c,d,e,f] = slot.affine;
          const sourceView = slot.camera ?? camera, sourceRole = slot.role ?? role;
          const headBoxes = standingHeadCut(sourceView,sourceRole,pair[index]).map(m=>m.box);
          const head = headBoxes.flatMap(corners).map(([x,y])=>[a*x+c*y+e,b*x+d*y+f]);
          const body = corners(wardrobe.bodyRoles[role].box);
          regions[role+'Head'] = sampleBox(space,head,displacement);
          regions[role+'Body'] = sampleBox(space,body,displacement);
          regions[role+'Figure'] = sampleBox(space,[...head,...body],displacement);
        }
        result[key] = { frame:await sharp(frame).removeAlpha().raw().toBuffer({resolveWithObject:true}),...regions };
      }
    }
  }
  return result;
}

function changed(a, b, rect) {
  assert.deepEqual([a.info.width,a.info.height,a.info.channels], [b.info.width,b.info.height,3]);
  const {width,height} = a.info;
  const [l,t,r,d] = rect.map((value,i) => Math.round(value * (i%2 ? height : width)));
  let pixels = 0;
  for (let y=t; y<d; y++) for (let x=l; x<r; x++) {
    const i = (y*width+x)*3;
    if (Math.max(...[0,1,2].map(c => Math.abs(a.data[i+c]-b.data[i+c]))) > 12) pixels++;
  }
  return pixels;
}

async function changedFabric(sharp, camera, role, a, b) {
  const shot = findStandingMotion('standing_stance','fighter',camera);
  const {still,picture} = standingAnimationAppearance(camera,player,rival);
  const layer = role+'Jacket';
  const {data:loom,info} = await sharp(join('public',picture.layers[layer] ?? still.layers[layer]))
    .greyscale().raw().toBuffer({resolveWithObject:true});
  const [left,top,w,h] = shot.crop;
  const [x0,y0,width,height] = shot.bodyFits[role].box;
  const [xmin,ymin,xmax,ymax] = sampleBox(shot,corners([x0,y0+height*.36,width,height*.56]),0);
  let owned=0;
  for (let y=Math.ceil(ymin*a.info.height);y<ymax*a.info.height;y++) {
    for (let x=Math.ceil(xmin*a.info.width);x<xmax*a.info.width;x++) {
      const u=Math.floor((((x+.5)*2560/a.info.width)-left)*info.width/w);
      const v=Math.floor((((y+.5)*1440/a.info.height)-top)*info.height/h);
      if (loom[(v*info.width+u)*info.channels]<55) continue;
      const i=(y*a.info.width+x)*3;
      if ([0,1,2].some(ch=>Math.abs(a.data[i+ch]-b.data[i+ch])>8)) owned++;
    }
  }
  return owned;
}

// The native side camera shows the back of each neck against the room in
// Karate frame 14. Transferring a neutral head without the target outline
// leaves a thin point of skin behind each collar.
export async function verifyDeanKarateBoundary(browser, base, sharp, folder, shot) {
  const context = await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  try {
    await enableFullCurriculum(context);
    const fighter = {...player,athleteFace:'dean',athleteHair:'360-waves',athleteHairColor:'blond',athleteBeard:'none',
      giTop:'#eeeae2',giPants:'#942637',belt:'purple'};
    const opponent = {...rival,athleteFace:'dean',athleteHair:'shaved',athleteHairColor:'black',athleteBeard:'none',
      giTop:'#173e68',giPants:'#edf2ee',belt:'brown'};
    await context.addInitScript(save=>localStorage.setItem('jiuquest:v1',JSON.stringify(save)),
      {fighters:[fighter],npcs:[opponent],selectedFighterId:fighter.id,selectedOpponentId:opponent.id});
    const page=await context.newPage();
    await page.goto(base+'/?stancePlayer=legacy');
    await page.getByRole('button',{name:'Academy',exact:true}).click();
    await page.getByRole('radio',{name:'Karate Stance',exact:true}).check();
    const stage=page.locator('.mat-window [data-kind="stance"][data-move="stance_karate"]');
    await stage.locator('canvas[data-ready="true"]').waitFor();
    await stage.getByRole('button',{name:'Play',exact:true}).click();
    const frame=await canvasFrame(page,'.mat-window','side',14);
    await writeFile(join(folder,'dean-karate-nape.png'),frame);
    const [fighterPixels,room]=await Promise.all([
      sharp(frame).removeAlpha().raw().toBuffer(),
      sharp(join('public',shot.background)).resize(540,360,{fit:'fill'}).removeAlpha().raw().toBuffer(),
    ]);
    const contrast = ([x,y]) => {
      const i=3*(y*540+x);
      return Math.max(...[0,1,2].map(c=>Math.abs(fighterPixels[i+c]-room[i+c])));
    };
    const sites={lead:{outside:[[172,112],[171,113]],neck:[178,112]},
      other:{outside:[[332,114],[333,115],[334,116]],neck:[328,115]}};
    const probes={};
    for (const [role,site] of Object.entries(sites)) {
      const outside=site.outside.map(contrast),neck=contrast(site.neck);
      assert.ok(Math.max(...outside)<16 && neck>65,role+' follows the native Karate nape at frame 14');
      probes[role]={outside,neck};
    }
    return probes;
  } finally { await context.close(); }
}

// In the front Boxer view the near fighter faces away. The exposed neck
// should keep its skin tone across jacket colors, including the short band
// between the transferred head and the native rear collar.
export async function verifyBoxerNeck(browser, base, sharp, folder) {
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
  const colors=['#000000','#174d9e'], samples=[];
  try {
    await enableFullCurriculum(context);
    for (const color of colors) {
      const fighter={...player,stance:'boxer shell',athleteFace:'dean',athleteHair:'shaved',
        athleteHairColor:'black',athleteBeard:'none',giTop:color,giPants:'#000000'};
      const opponent={...rival,athleteFace:'dean',athleteHair:'shaved',athleteHairColor:'black',athleteBeard:'none'};
      const page=await context.newPage();
      await page.addInitScript(save=>localStorage.setItem('jiuquest:v1',JSON.stringify(save)),
        {fighters:[fighter],npcs:[opponent],selectedFighterId:fighter.id,selectedOpponentId:opponent.id});
      await page.goto(base+'/?stancePlayer=legacy');
      await page.getByRole('button',{name:'Academy',exact:true}).click();
      await page.locator('.mat-window [data-move="stance_boxing"]').getByRole('button',{name:'Front',exact:true}).click();
      const frame=await canvasFrame(page,'.mat-window','front',0);
      await writeFile(join(folder,'dean-boxer-front-'+color.slice(1)+'.png'),frame);
      const pixels=await sharp(frame).removeAlpha().raw().toBuffer();
      const at=(x,y)=>{const i=(y*540+x)*3;return [...pixels.subarray(i,i+3)];};
      const sample={neck:[at(205,88),at(207,89)],room:at(201,86),jacket:at(204,92)};
      assert.ok(sample.neck.every(([r,g,b])=>r>100 && r>g+12 && g>b+6),'both exposed rear-neck probes show skin');
      assert.ok(Math.max(...sample.room)<12,'the gap outside the silhouette stays clear');
      // At contact the second camera projects the rear of this same shaved
      // head onto the published side greeting. Nape and lapel must remain
      // distinct when only the saved jacket changes.
      await page.getByRole('radio',{name:'Wrestling Stance',exact:true}).check();
      const neutral=page.locator('.mat-window [data-move="standing_stance"]');
      await neutral.getByRole('button',{name:'Side',exact:true}).click();
      await canvasFrame(page,'.mat-window','side',0);
      await page.emulateMedia({reducedMotion:'no-preference'});
      const gesture=(await greetingFrames(page,[45],undefined,[1280,720])).get(45);
      await writeFile(join(folder,'dean-greeting-contact-'+color.slice(1)+'.png'),gesture);
      const contact=await sharp(gesture).removeAlpha().raw().toBuffer();
      const rgb=(x,y)=>[...contact.subarray((y*1280+x)*3,(y*1280+x)*3+3)];
      // This diagonal across the bare nape is wholly inside skin at frame 45.
      // A continuous lighting gradient passes through the midpoint of the
      // two nearby rows. The former join produced a narrow dark stripe there.
      const napeLine=[[507,155],[509,156],[511,157],[512,158],[513,159],[515,161]];
      const underEar=[[512,160],[514,161],[515,162],[516,163],[517,164]];
      const luminance=(x,y)=>{
        const [r,g,b]=rgb(x,y);
        return .299*r+.587*g+.114*b;
      };
      const deviation=([x,y])=>Math.abs(luminance(x,y)-(luminance(x,y-2)+luminance(x,y+2))/2);
      const napeOffsets=napeLine.map(deviation),earOffsets=underEar.map(deviation);
      const mean=values=>values.reduce((total,value)=>total+value,0)/values.length;
      // Below the diagonal the same overlap ended in a shallow stair-step
      // across the nape, still several pixels above the real gi collar.
      const lowerEdge=[[500,160],[501,160],[502,160],[506,161],[507,161],[509,162]];
      const lowerSteps=lowerEdge.map(([x,y])=>Math.abs(luminance(x,y+1)-luminance(x,y)));
      sample.greetingNeckDeviation={
        nape:mean(napeOffsets),underEar:mean(earOffsets),max:Math.max(...napeOffsets,...earOffsets),
        lowerStep:mean(lowerSteps),
      };
      sample.greetingNape=[rgb(505,162),rgb(508,162),rgb(511,164)];
      sample.greetingLapel=rgb(500,176);
      assert.ok(sample.greetingNape.every(([r,g,b])=>r>90 && r>g+15 && g>b+8),
        'the selected rear neck fills the native greeting silhouette through contact');
      // The dojo sign passes behind this strip of Dean's head. Its white and
      // blue lettering shows through if the upper blending edge loses opacity.
      const upperNape=[[522,154],[524,156],[526,159],[528,161]];
      assert.ok(upperNape.every(([x,y])=>{
        const [r,,b]=rgb(x,y);
        return r-b>72;
      }),'the shaved upper nape keeps its photographed skin color in front of the dojo sign');
      samples.push(sample);
      await page.close();
    }
    const [blackGi,blueGi]=samples;
    for (const [i,sample] of samples.entries()) {
      const {nape,underEar,max,lowerStep}=sample.greetingNeckDeviation;
      assert.ok(nape<5 && underEar<5 && max<10 && lowerStep<5,
        `shaved Dean’s greeting neck has continuous lighting in the ${colors[i]} gi (nape ${nape.toFixed(1)}, under ear ${underEar.toFixed(1)}, max ${max.toFixed(1)}, lower edge ${lowerStep.toFixed(1)})`);
    }
    const distance=(a,b)=>Math.max(...a.map((value,i)=>Math.abs(value-b[i])));
    assert.ok(blackGi.neck.every((pixel,i)=>pixel.every((value,c)=>Math.abs(value-blueGi.neck[i][c])<6)),
      'the native exposed neck is independent of the jacket tint');
    assert.ok(blueGi.jacket[2]-blackGi.jacket[2]>60,'the adjacent genuine jacket takes the selected blue');
    for(let i=0;i<samples[0].greetingNape.length;i++) {
      assert.ok(distance(samples[0].greetingNape[i],samples[1].greetingNape[i])<15,
        'recoloring the gi retains the exposed neck at contact');
    }
    assert.ok(distance(samples[0].greetingLapel,samples[1].greetingLapel)>65,
      'the new jacket color reaches the native collar immediately below the head');
    return samples;
  } finally { await context.close(); }
}

export async function verifyRosterGreetingNecks(browser, base, sharp, folder) {
  const isaiah={athleteFace:'isaiah',athleteHair:'360-waves',athleteHairColor:'groom'};
  const bruce={athleteFace:'bruce',athleteHair:'short-casual',athleteHairColor:'groom'};
  const celeste={athleteFace:'celeste',athleteHair:'straight-bangs',athleteHairColor:'groom'};
  const blond={athleteFace:'vivian',athleteHair:'straight-bangs',athleteHairColor:'blond'};
  const aera={athleteFace:'aera',athleteHair:'messy-bob',athleteHairColor:'groom'};
  const tuya={athleteFace:'tuya',athleteHair:'messy-bob',athleteHairColor:'black'};
  const etta={...tuya,athleteFace:'etta'};
  const casts=[
    ['waves',isaiah,celeste,[26,38,45]],['short',bruce,isaiah,[26,38,45]],
    ['long',celeste,blond,[38,45]],['aera-bob',aera,tuya,[60]],['tuya-bob',tuya,aera,[45]],
    ['etta-bob',etta,isaiah,[60]],
  ];
  const measurements=[];
  for (const [name,left,right,phases] of casts) {
    const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    try {
      await enableFullCurriculum(context);
      const fighter={...player,...left,athleteBeard:'none',giTop:'#000000'};
      const opponent={...rival,...right,athleteBeard:'none',giTop:'#174d9e'};
      await context.addInitScript(save=>localStorage.setItem('jiuquest:v1',JSON.stringify(save)),
        {fighters:[fighter],npcs:[opponent],selectedFighterId:fighter.id,selectedOpponentId:opponent.id});
      const page=await context.newPage();
      if (name==='etta-bob') {
        const green=await sharp({create:{width:1280,height:720,channels:3,background:'#00ff00'}})
          .webp({lossless:true}).toBuffer();
        await page.route(/\/assets\/stance-motion\/room\/[^?#]+\.webp(?:[?#].*)?$/,
          route=>route.fulfill({contentType:'image/webp',body:green}));
      }
      await page.goto(base+'/?stancePlayer=legacy');
      await page.getByRole('button',{name:'Academy',exact:true}).click();
      await canvasFrame(page,'.mat-window','side',0);
      await page.emulateMedia({reducedMotion:'no-preference'});
      const frames=await greetingFrames(page,phases,undefined,[1280,720]);
      for (const [frame,png] of frames) {
        await writeFile(join(folder,`nape-${name}-${frame}.png`),png);
        const pixels=await sharp(png).removeAlpha().raw().toBuffer();
        const at=(x,y)=>(1280*y+x)*3;
        const light=(x,y)=>{
          const i=at(x,y);
          return .299*pixels[i]+.587*pixels[i+1]+.114*pixels[i+2];
        };
        const meanRgb=(x,y,radius)=>{
          const sum=[0,0,0], area=(radius*2+1)**2;
          for(let dy=-radius;dy<=radius;dy++) for(let dx=-radius;dx<=radius;dx++) {
            const i=at(x+dx,y+dy);
            for(let c=0;c<3;c++) sum[c]+=pixels[i+c];
          }
          return sum.map(value=>value/area);
        };
        const sample={name,frame};
        if (name==='etta-bob') {
          // The green room exposes any gap between the photographed nape
          // and the bob. Both pixels retain the color from the ordinary dojo.
          const room=at(640,80);
          assert.ok(pixels[room]<10 && pixels[room+1]>245,'the green test backdrop is visible behind the fighters');
          for(const [x,y,expected] of [[511,166,[93,55,39]],[514,169,[101,59,41]]]) {
            const i=at(x,y);
            assert.ok(expected.every((v,c)=>Math.abs(v-pixels[i+c])<10),
              'Etta’s nape covers the room between the strands of her borrowed bob');
          }
        } else if (left.athleteHair==='messy-bob') {
          // These areas are clear of the selected strands. The reference RGB
          // is the 3×3 mean from the same face and pose with a shaved head.
          const sites=name==='aera-bob'
            ? [[499,172,[218,162,121]],[494,163,[185,140,110]]]
            : [[510,165,[138,89,59]],[500,160,[125,84,63]]];
          for(const [x,y,shaved] of sites) {
            const skin=meanRgb(x,y,1);
            assert.ok(skin.every((v,c)=>Math.abs(v-shaved[c])<18),
              `${left.athleteFace}’s exposed neck keeps its own skin tone below the messy bob`);
          }
        } else if (frame===26 && name==='waves') {
          // Isaiah's cropped nape ends to the right of this strip of blue wall.
          for(const y of [144,145,146]) {
            const wall=meanRgb(469,y,1);
            for(const x of [473,475]) {
              assert.ok(wall.every((v,c)=>Math.abs(v-pixels[at(x,y)+c])<10),
                'the blue wall remains visible along the outside of Isaiah’s cropped nape');
            }
          }
        } else if (frame===26) {
          // The turn exposes a previously uncovered patch just beneath Bruce's
          // hairline. Every interior pixel should share the adjacent neck tone.
          const nearby=meanRgb(495,163,1);
          const interior=[[489,160],[491,160],[490,161],[491,161]];
          for(const [x,y] of interior) {
            const i=at(x,y);
            assert.ok(nearby.every((v,c)=>Math.abs(v-pixels[i+c])<20),
              'the room stays behind Bruce’s exposed nape during the greeting turn');
          }
        } else if (name==='long') {
          // These 5×5 patches follow the same photographed locks across the
          // nape on the left and the side of the jaw on the right. Both sit
          // inside the skin repair's footprint. Removing the strands here
          // exposes the skin underneath even when the rest of the hair survives.
          const sites=frame===38
            ? [[510,172,[55,21,9]],[781,164,[127,99,66]]]
            : [[509,171,[55,21,9]],[781,164,[137,110,73]]];
          sample.locks=sites.map(([x,y])=>meanRgb(x,y,2));
          for (const [i,[,,expected]] of sites.entries()) {
            assert.ok(sample.locks[i].every((v,c)=>Math.abs(v-expected[c])<15),
              `${i?'Vivian’s borrowed blond':'Celeste’s native brown'} hair covers the neck in greeting frame ${frame}`);
          }
          if (frame===45) {
            // Opaque strands deeper in Celeste's bob cross the registered
            // foreground boundary here. Compare with the native hair photo.
            const swath=[[513,159,[74,32,19]],[510,157,[61,22,8]]];
            for(const [x,y,photo] of swath) {
              const i=at(x,y);
              assert.ok(photo.every((v,c)=>Math.abs(v-pixels[i+c])<10),
                'the foreground matte preserves opaque strands across Celeste’s nape');
            }
          }
        } else {
          // Compare the one-row step at the photographed collar cut to local
          // skin luminance. This measures the same discontinuity on both faces.
          const sites=frame===38
            ? [[501,157],[502,157],[508,159],[513,161],[515,162]]
            : [[500,160],[501,160],[502,160],[506,161],[507,161],[509,162]];
          let jumps=0,level=0;
          for (const [x,y] of sites) {
            level+=light(x,y);
            jumps+=Math.abs(light(x,y+1)-light(x,y));
          }
          sample.relativeStep=jumps/level;
          assert.ok(sample.relativeStep<.04,`${left.athleteFace} has continuous exposed nape lighting in frame ${frame}`);
          const skin=meanRgb(...(frame===38?[510,166]:[505,166]),1);
          assert.ok(skin[0]>skin[1]+15 && skin[1]>skin[2]+3 && (name==='waves'?skin[0]<100:skin[0]>125),
            `${left.athleteFace} keeps the selected complexion below the short hairstyle`);
          if (name==='waves' && frame===45) {
            // Celeste faces the camera. The cast shadow under her chin crosses
            // the head/neck boundary and should continue across both patches.
            const outer=meanRgb(752,177,1),inner=meanRgb(759,178,1);
            assert.ok(outer.every((v,c)=>Math.abs(v-inner[c])<25),
              'Celeste’s under-jaw shadow continues onto the forward-facing neck');
          }
        }
        measurements.push(sample);
      }
    } finally { await context.close(); }
  }
  return measurements;
}

export async function verifyStandingAppearance({ browser, base, artifacts }) {
  const sharp = loadSharp(), pictures = {}, measurements = [], errors = [];
  const folder = join(artifacts,'standing-animation');
  const { shots:receipts }=JSON.parse(await readFile(new URL('./standing_motion_receipts.json',import.meta.url),'utf8'));
  await mkdir(folder,{recursive:true});
  for (const [name, [fighter, opponent]] of Object.entries(variants)) {
    const mobile = name.startsWith('classicRival');
    const context = await browser.newContext({ viewport:mobile ? {width:390,height:844} : {width:1440,height:900},
      isMobile:mobile, hasTouch:mobile, reducedMotion:'reduce', deviceScaleFactor:1 });
    try {
      await enableFullCurriculum(context);
      await context.addInitScript(save => {
        if (sessionStorage.getItem('standing-seed')) return;
        localStorage.setItem('jiuquest:v1', JSON.stringify(save));
        sessionStorage.setItem('standing-seed','1');
      }, { selectedFighterId:fighter.id, fighters:[fighter], npcs:[opponent,...UNREAL_STANCES
        .filter(item=>item.id!=='wrestling' && unrealClipViews(item.loopMoveId,'opponent').length)
        .map(item=>({...opponent,id:'rival-'+item.id,name:'Rival '+item.label,stance:item.stance}))] });
      const page = await context.newPage();
      page.on('pageerror',error=>errors.push(name+': '+error.message));
      await page.goto(base + '/?studies=off&stancePlayer=legacy');
      const nav = name => page.getByRole('button',{name,exact:true}).click();
      await nav('Academy');
      const active = page.locator('.mat-window '+stanceStage);
      const button = name => active.getByRole('button',{name,exact:true});
      const capture = async (scope,camera,frame) => {
        const png = await canvasFrame(page,scope,camera,frame);
        if (name === 'saved' || name === 'classic') await writeFile(join(folder,name+'-'+camera+'-'+frame+'.png'),png);
        return sharp(png).removeAlpha().raw().toBuffer({resolveWithObject:true});
      };
      await active.waitFor();
      await savedPair(page,[fighter,opponent]);
      assert.equal(await page.getByRole('group',{name:'Standing view',exact:true}).count(),0);
      pictures[name] = {};
      for (const camera of cameras) {
        if (camera === 'front') { await nav('Profile'); await nav('Academy'); }
        await button(camera === 'side' ? 'Side' : 'Front').click();
        const rest = await capture('.mat-window',camera,0);
        assert.equal(await button('Play').count(),1,'reduced motion initially holds the personalized pose');
        await button('Play').click();
        const moving = await capture('.mat-window',camera,14);
        pictures[name][camera] = {rest,moving};
        await button('Pause').click();
        const atPause = await active.locator('canvas[data-frame]').getAttribute('data-frame');
        await page.waitForTimeout(130);
        assert.equal(await active.locator('canvas[data-frame]').getAttribute('data-frame'),atPause);
      }
      if (['saved','leadHair','otherPants'].includes(name)) {
        await page.emulateMedia({reducedMotion:'no-preference'});
        await button('Side').click();
        const greeting = findStandingMotion('match_greeting','fighter','side');
        const photographed = Object.keys(receipts['match_greeting/fighter-side'].matchedWardrobeFrames).map(Number).sort((a,b)=>a-b);
        assert.deepEqual(greeting.keys.map(key=>key.sourceFrame), photographed);
        assert.deepEqual([greeting.frames,greeting.fps,photographed[0],photographed.at(-1)], [99,30,0,98]);
        const phases = name === 'saved' ? [...photographed,...greeting.keys.map(key=>key.startFrame),...greetingSamples] : greetingSamples;
        const frames = await greetingFrames(page,phases,name==='saved' ? greeting : undefined);
        pictures[name].greeting = new Map(await Promise.all(greetingSamples.map(async phase => [
          phase, await sharp(frames.get(phase)).removeAlpha().raw().toBuffer({resolveWithObject:true}),
        ])));
        const opener = page.locator('.mat-window [data-move="match_greeting"]');
        if (name === 'saved') {
          for (const [phase,bytes] of frames) await writeFile(join(folder,'greeting-'+phase+'.png'),bytes);
          const floor = await verifyGreetingFloor(sharp, greeting, frames, pictures.saved.side.rest.data);
          measurements.push({stage:'greeting', floor});
          await opener.waitFor({state:'detached'});
          await active.locator('canvas[data-ready="true"]').waitFor();
        } else {
          await opener.getByRole('button',{name:'Skip',exact:true}).click();
        }
      }
      if (name === 'saved') {
        await page.emulateMedia({ reducedMotion:'reduce' });
        await button('Play').waitFor();
        assert.equal(await page.locator('.mat-window .grappling-snapshot-stage').count(),0,
          'reduced motion pauses the stance after the greeting');
        await nav('Profile');
        await page.reload();
        await nav('Training');
        // Preview mode keeps the saved stance animation for Standing Arm Lock.
        await page.getByRole('button',{name:/Standing Arm Lock/}).first().click();
        const training = await capture('main','side',0);
        assert.equal(changed(pictures.saved.side.rest,training,[0,0,1,1]),0,
          'Training repaints the same saved player and primary rival after reload');
      }
      if (['saved','leadHair','otherHair','otherPants','classic','classicHair','classicRival','classicRivalHair','classicRivalFace'].includes(name)) {
        await nav('Profile');
        // Starting the greeting also starts a match. Return to a fresh idle
        // Academy for the separate selection of each saved rival's own stance.
        await page.reload();
        await nav('Academy');
        const pair = await savedPair(page,[fighter,opponent]);
        pictures[name].named = await namedFrames(page,sharp,pair,name.startsWith('classic'),receipts);
      }
    } finally { await context.close(); }
  }

  for (const camera of cameras) {
    const region = ranges[camera];
    const { rest, moving } = pictures.saved[camera];
    const motion = Object.fromEntries([...roles,'floor'].map(k => [k,changed(rest,moving,region[k])]));
    assert.ok(motion.lead > 35 && motion.other > 35, camera+' moves both athletes: '+JSON.stringify(motion));
    assert.ok(motion.floor < Math.min(motion.lead,motion.other)/4, camera+' keeps the dojo floor registered: '+JSON.stringify(motion));
    measurements.push({camera,motion});
    // Compare the two lead actors with the same shared cut to isolate body fit.
    for (const [base,variant,role] of [['leadHair','leadBody','lead'],['saved','otherFace','other']]) {
      const changedJacket = await changedFabric(sharp,camera,role,pictures[base][camera].rest,pictures[variant][camera].rest);
      assert.ok(changedJacket>=5,camera+' '+role+' uses the selected body fit below the neckline');
      measurements.push({camera,variant,changedJacket});
    }
    for (const [base,variant,role] of [
      ['saved','leadHair','lead'], ['saved','otherHair','other'], ['saved','leadJacket','lead'],
      ['saved','otherPants','other'], ['saved','otherFace','other'], ['leadHair','leadBody','lead'],
      ['classic','classicHair','lead'], ['classic','classicSkin','lead'], ['classicRival','classicRivalHair','other'],
      ['classicRival','classicRivalFace','other'], ['classic','bothClassic','other'], ['classicRival','bothClassic','lead'],
    ]) {
      const opposite = roles.find(candidate => candidate !== role);
      for (const phase of ['rest','moving']) {
        const original = pictures[base][camera][phase], edited = pictures[variant][camera][phase];
        const owned = changed(original,edited,region[role]), unaffected = changed(original,edited,region[opposite]);
        assert.ok(owned >= 8, [camera,variant,phase,role,owned].join(' '));
        assert.ok(unaffected < Math.max(7,owned*.025), [camera,variant,phase,opposite,unaffected,'vs',owned].join(' '));
        assert.equal(changed(original,edited,region.floor),0,'changing the fighter leaves the floor intact');
        measurements.push({camera,variant,phase,owned,unaffected});
      }
    }
  }
  for (const [variant,role,other] of [['leadHair','lead','other'],['otherPants','other','lead']]) {
    for (const phase of greetingSamples) {
      const original = pictures.saved.greeting.get(phase), edited = pictures[variant].greeting.get(phase);
      const own = changed(original,edited,ranges.side[role]), opponent = changed(original,edited,ranges.side[other]);
      assert.ok(own > 8 && opponent < Math.max(7,own*.025),variant+' affects the correct fighter in greeting frame '+phase);
      measurements.push({stage:'greeting',phase,variant,own,opponent});
    }
  }
  for (const [base,variant,region] of [['saved','leadHair','leadHead'],['saved','otherHair','otherHead'],['saved','otherPants','otherBody'],
    ['classic','classicHair','leadHead'],['classicRival','classicRivalHair','otherHead'],['classicRival','classicRivalFace','otherFigure']]) {
    for (const [key,saved] of Object.entries(pictures[base].named)) {
      const edited = pictures[variant].named[key];
      const scene = changed(saved.frame,edited.frame,[0,0,1,1]);
      if (variant==='classicRivalFace') {
        // Tuya and Standard have different body fits even from the back.
        assert.ok(changed(saved.frame,edited.frame,saved.otherHead)>6,key+' changes the migrated rival’s head');
      }
      const owned = changed(saved.frame,edited.frame,saved[region]);
      assert.ok(owned>6 && scene-owned<Math.max(10,scene*.04), key+' '+variant+' painted '+owned+' of '+scene+' changed pixels on the selected fighter');
      measurements.push({stage:key,variant,owned,scene});
    }
  }
  const neck=await verifyDeanKarateBoundary(browser,base,sharp,folder,findStandingMotion('stance_karate','fighter','side'));
  measurements.push({stage:'dean-karate',neck});
  measurements.push({stage:'dean-boxer',neck:await verifyBoxerNeck(browser,base,sharp,folder)});
  measurements.push({stage:'roster-greeting-necks',samples:await verifyRosterGreetingNecks(browser,base,sharp,folder)});
  assert.deepEqual(errors,[],'the saved standing pairs render without browser errors');
  await writeFile(join(folder,'pixels.json'),JSON.stringify(measurements,null,2)+'\n');
  return measurements;
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STANDING_MEDIA_DIRECTORIES } from '../src/unreal/standingMedia.js';
import { standingMediaVersion } from '../tools/standing_media_version.mjs';
import test from 'node:test';
import { loadSharp } from '../tools/build_unreal_athlete_heads.mjs';
import { PRESET_FACES } from '../src/unreal/athleteHeadOptions.js';
import { hasFeminineBody } from '../src/unreal/athleteBody.js';
import { standingHeadPictures } from '../src/unreal/athleteHeads.js';
import { standingGroomCut, standingHeadCut } from '../src/unreal/standingAnimationAppearance.js';
import { addStandingHands, drawStandingHandContact } from '../src/unreal/standingBodyFit.js';
import sidePose from '../tools/standing_hairstyle_pose.json' with { type: 'json' };
import frontPose from '../tools/standing_front_hairstyle_pose.json' with { type: 'json' };
import stills from '../src/unreal/positionStills.data.js';
import { fittedStandingEyes, fittedStandingJackets, fittedStandingSprite } from '../src/unreal/standingPoseFit.js';
import fit from '../src/unreal/standingFit.json' with { type: 'json' };
import eyeTiles from '../src/unreal/standingEyeTiles.json' with { type: 'json' };
import fitProof from '../src/unreal/standingFit.pins.json' with { type: 'json' };

const oldRegistration = { ...stills.find(row=>row.position==='standing'),
  sourceSequence:'/Game/StandingPortrait_20261205_v3final/LS_StandingReference' };

test('the fitted artwork is pinned to the five revised wardrobe captures', () => {
  const passes = ['ref__base', 'ref__lead-belt-white', 'ref__lead-gi-white', 'ref__other-belt-white', 'ref__other-gi-white'];
  assert.deepEqual(Object.keys(fitProof.after).sort(), passes);
  assert.deepEqual(Object.keys(fitProof.before).sort(), passes);
  for (const pass of passes) {
    assert.match(fitProof.after[pass], /^[a-f0-9]{64}$/);
    assert.notEqual(fitProof.after[pass], fitProof.before[pass], pass);
  }
  const folder = new URL('../public/assets/unreal-positions/standing/shoulders/', import.meta.url);
  const names = readdirSync(folder, {recursive:true}).map(name => name.replaceAll('\\', '/')).filter(name => name.endsWith('.webp')).sort();
  const hash = createHash('sha256');
  for (const name of names) {
    const bytes = readFileSync(new URL(name, folder));
    hash.update(name + ' ' + createHash('sha256').update(bytes).digest('hex') + '\n');
  }
  assert.equal(names.length, 100);
  assert.equal(hash.digest('hex'), fitProof.patchSetSha256);
});

test('each head in the previous side pose uses its own iris tile in the same crop and hairstyle', async () => {
  const sharp = loadSharp();
  const still = oldRegistration;
  for (const [role, faces] of Object.entries(eyeTiles)) {
    for (const { box, names } of Object.values(faces)) {
      assert.equal(names.length, 36);
      const patches = names.map(name => {
        const url = '/assets/unreal-positions/standing/heads/' + name + '.webp';
        const [eye] = fittedStandingEyes(still, [{ role, url }]);
        return eye;
      });
      assert.equal(new Set(patches.map(patch => patch.style.backgroundPosition)).size, names.length);
      assert.equal(new Set(patches.map(patch => patch.url)).size, 1);
      const { width, height, hasAlpha } = await sharp(readFileSync(new URL('../public' + patches[0].url, import.meta.url))).metadata();
      assert.deepEqual([width, height, hasAlpha], [box[2] * names.length, box[3], true]);
    }
  }
});

test('each outfit in the previous side pose has a matching dark and tintable patch in each role', async () => {
  const still = oldRegistration;
  const sharp = loadSharp();
  for (const role of ['lead', 'other']) {
    const layer = role + 'Jacket';
    const sources = [{ [layer]: still.layers[layer] }, { [layer]: '/assets/unreal-positions/standing/heads/' + role + '-jacket-dean.webp' }];
    for (const { id } of PRESET_FACES) {
      for (const styled of [false, true]) {
        const fighter = { athleteFace: id, athleteHair: 'shaved', athleteHairStyled: styled };
        const { layers } = standingHeadPictures(still, { [role]: fighter });
        const patch = fittedStandingJackets(still, layers).find(candidate => candidate.layer === layer);
        assert.equal(patch.url.includes('/feminine/'), hasFeminineBody(id), id);
        assert.equal(patch.waistUrl.includes('/feminine/'), hasFeminineBody(id), id);
        sources.push(layers);
      }
    }
    for (const layers of sources) {
      const patch = fittedStandingJackets(still, layers).find(candidate => candidate.layer === layer);
      for (const url of [patch.url, patch.waistUrl]) {
        const meta = await sharp(readFileSync(new URL('../public' + url, import.meta.url))).metadata();
        const [, , width, height] = fit[role].box;
        assert.deepEqual([meta.width, meta.height], [width, height * 2], url);
      }
    }
    const point = fittedStandingSprite({ role, style: { left:'32%', top:'5%', width:'12%', height:'15%' } }, still);
    assert.ok(point.transform.includes('matrix(') && !point.transform.includes('NaN'));
  }
});

test('the new native pose uses its own face, hair and garment placement', () => {
  const still = stills.find(row=>row.position==='standing');
  assert.notEqual(still.sourceSequence,oldRegistration.sourceSequence);
  const part = {role:'lead',url:'/assets/unreal-positions/standing/heads/lead-original-shaved-black-none.webp',
    style:{left:'31%',top:'8%',width:'15%',height:'21%'}};
  assert.deepEqual(fittedStandingEyes(still,[part]),[]);
  assert.deepEqual(fittedStandingJackets(still,{}),[]);
  assert.deepEqual(fittedStandingSprite(part,still),part.style);
});

test('standing head and hair registration follows the native eye and nose landmarks', () => {
  // Measured independently on the paired camera before and after the head pitch,
  // in the native frame. The web artwork crops 510 px at the left and 255 at the top.
  const points = {
    lead: [[1155.853,462.9343,1155.8163,463.1554], [1170.9122,485.6202,1168.6748,486.9655]],
    other: [[1459.377,449.1386,1459.4492,449.3534], [1447.9814,474.4596,1450.384,475.4064]],
  };
  for (const [role, landmarks] of Object.entries(points)) {
    const [a, b, tx, c, d, ty] = fit[role].transform;
    for (const [x0, y0, x1, y1] of landmarks) {
      const x = x0 - 510, y = y0 - 255;
      assert.ok(Math.hypot(a*x+b*y+tx - (x1-510), c*x+d*y+ty - (y1-255)) < 1, role);
    }
  }
});

test('the revised camera plates preserve the selected body at the chest and waist in both roles', async () => {
  const sharp = loadSharp();
  const root = new URL('../public/assets/unreal-positions/standing/shoulders/', import.meta.url);
  for (const [role, { box: [left, top, width, height] }] of Object.entries(fit)) {
    const jacket = async path => sharp(readFileSync(new URL(path, root)))
      .extract({left: 0, top: height, width, height}).extractChannel('green').raw().toBuffer();
    const baseline = await jacket(`hair-bases/aoi/${role}-jacket.webp`);
    function edge(pixels, row, fromRight) {
      const [lo, hi] = role === 'lead' ? [120, 415] : [610, 940];
      for (let x = fromRight ? hi : lo; x >= lo && x <= hi; x += fromRight ? -1 : 1) {
        const local = Math.round(x*1.5) - left;
        if (local >= 0 && local < width && pixels[(Math.round(row*1.5)-top)*width+local] > 68) return x;
      }
      assert.fail('Missing jacket edge at ' + role + ' ' + row);
    }
    for (const { id } of PRESET_FACES.filter(face => hasFeminineBody(face.id))) {
      const fitted = await jacket(`feminine/hair-bases/${id}/${role}-jacket.webp`);
      for (const [row, front, minimum] of [[240, true, 3], [285, false, 12]]) {
        const fromRight = (role === 'lead') === front;
        const travel = edge(fitted, row, fromRight) - edge(baseline, row, fromRight);
        assert.ok(travel*(role === 'lead' ? 1 : -1) >= minimum, `${id} ${role} at row ${row}`);
      }
    }
  }
});

for (const [camera,directory,manifest] of [
  ['side','standing','athletePresetStanding.pins.json'],
  ['front','standing-front','athletePresetStandingFront.pins.json'],
]) test(camera+' standing roles publish the verified natural and hairless assets for every preset', () => {
  const proofs = JSON.parse(readFileSync(new URL('../src/unreal/'+manifest, import.meta.url)));
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const recipe = readFileSync(new URL('../tools/unreal_standing_portrait.json', import.meta.url), 'utf8');
  assert.equal(digest(recipe.replaceAll('\r\n', '\n')), proofs.recipeSha256);
  assert.ok([proofs.recipeSha256, digest(recipe.replaceAll('\r\n','\n').replaceAll('\n','\r\n'))].includes(proofs.nativeRecipeSha256));
  assert.equal(proofs.sequence, stills.find((entry) => entry.position === 'standing').sourceSequence);
  assert.deepEqual(Object.keys(proofs.faces).sort(), PRESET_FACES.map((face) => face.id).sort());
  for (const [id, face] of Object.entries(proofs.faces)) {
    assert.deepEqual(Object.keys(face).sort(), ['lead', 'other']);
    for (const [role, states] of Object.entries(face)) {
      assert.deepEqual(Object.keys(states).sort(), ['hairless', 'natural']);
      for (const [kind, pins] of Object.entries(states)) {
        if (kind === 'natural') assert.match(pins.hairMattePng, /^[a-f0-9]{64}$/);
        assert.match(pins.blackPng, /^[a-f0-9]{64}$/);
        assert.match(pins.whitePng, /^[a-f0-9]{64}$/);
        assert.notEqual(pins.blackPng, pins.whitePng);
        const type = kind === 'natural' ? 'presets' : 'hair-bases';
        for (const layer of ['base', 'jacket']) {
          const path = new URL('../public/assets/unreal-positions/' + directory + '/' + type + '/' + id +
            '/' + role + '-' + layer + '.webp', import.meta.url);
          assert.equal(digest(readFileSync(path)), pins[layer + 'Webp'], path.pathname);
        }
      }
    }
  }
});

test('the raised collar takes the chosen gi color, and photographed long locks stay in front in both cameras', async () => {
  const sharp = loadSharp();
  const probes = {
    standing: { lead:{collar:[544,269],lock:[581,266]}, other:{collar:[1067,248],lock:[1043,254]} },
    'standing-front': { lead:{collar:[696,332],lock:[725,334]}, other:{collar:[1002,303],lock:[1017,317]} },
  };
  for (const [camera,roles] of Object.entries(probes)) {
    for (const [role,{collar,lock}] of Object.entries(roles)) {
      const jacket = async (folder,id,[left,top]) => {
        const file=new URL('../public/assets/unreal-positions/'+camera+'/'+folder+'/'+id+'/'+role+'-jacket.webp',import.meta.url);
        const [,green]=await sharp(readFileSync(file)).extract({left,top,width:1,height:1}).raw().toBuffer();
        return green;
      };
      for (const {id} of PRESET_FACES) {
        const light=await jacket('hair-bases',id,collar);
        assert.ok(light>100,camera+' '+role+' '+id+' has native garment light at the exposed nape ('+light+')');
      }
      // The two probes are distinct: a photographed lock sits in front of
      // the lapel while the short rear shoulder fold remains in view.
      for (const fit of ['','feminine/']) {
        const hairless=await jacket(fit+'hair-bases','celeste',lock);
        const natural=await jacket(fit+'presets','celeste',lock);
        assert.ok(hairless>100 && natural<26, camera+' '+role+' '+fit+'long lock defeats gi tint ('+hairless+', '+natural+')');
      }
    }
  }
});

test('the braid around Jelena’s bun stays visible when her hair moves or changes color', async () => {
  const sharp = loadSharp();
  const sites = {side:{lead:[606,148],other:[1023,129]}, front:{lead:[685,219],other:[998,205]}};
  const native = {look:'unreal', athleteFace:'jelena'};
  const grey = {...native, athleteHairStyled:true, athleteHair:'braided-updo', athleteHairColor:'grey'};
  for (const [camera, roles] of Object.entries(sites)) {
    for (const [role, [cx,cy]] of Object.entries(roles)) {
      const layers = [
        ...standingHeadCut(camera,role,native),
        ...standingGroomCut(camera,role,native),
        ...standingGroomCut(camera,role,grey),
      ];
      assert.equal(layers.length, 3);
      for (const {url, box:[x,y,width,height]} of layers) {
        const {data,info} = await sharp(readFileSync(new URL('../public'+url,import.meta.url)))
          .ensureAlpha().extractChannel('alpha').raw().toBuffer({resolveWithObject:true});
        for (const [dx,dy] of [[0,0],[-4,0],[4,0],[0,-4],[0,4]]) {
          const u=Math.floor((cx+dx-x)*info.width/width),v=Math.floor((cy+dy-y)*info.height/height);
          assert.ok(u>=0 && u<info.width && v>=0 && v<info.height && data[v*info.width+u]>=248,
            camera+' '+role+' '+url+' retains the photographed outer braid');
        }
      }
    }
  }
});

const standingCameras = { standing: sidePose, 'standing-front': frontPose };

test('a retracting hand reveals the opponent’s chosen gi at contact and leaves the open-air edge clear', () => {
  const w = 32, h = 18;
  const hand = {box:[10,20,w,h], wrist:[13,28], center:[25,28], axis:[1,0], half:[16,9], feather:2};
  const image = () => ({data:new Uint8ClampedArray(w*h*4)});
  const layer = pixels => ({getContext:() => ({getImageData:(...bounds) => {
    assert.deepEqual(bounds, hand.box);
    return pixels;
  }})});
  for (const tint of [[17,42,88,255], [182,31,43,255]]) {
    const skin = image(), gi = image();
    for (let y = 1; y < h-1; y++) {
      for (let x = 2; x < w-1; x++) {
        const pixel = 4*(y*w+x);
        if (x < 20) skin.data[pixel+3] = 255;
        else if (y < 9) gi.data.set(tint, pixel);
      }
    }
    const opponent = layer(gi);
    let painted;
    const plate = {getContext:() => ({putImageData:result => { plate.pixels = result.data; }})};
    opponent.ownerDocument = {createElement:() => plate};
    const ctx = {createImageData:image, drawImage:(source,x,y) => {
      assert.equal(source, plate);
      assert.deepEqual([x,y,source.width,source.height], hand.box);
      painted = source.pixels;
    }};
    drawStandingHandContact(ctx, [hand], layer(skin), opponent);
    const pixel = (x,y) => Array.from(painted.subarray(4*(y*w+x), 4*(y*w+x+1)));
    assert.deepEqual(pixel(19,5), tint, 'the newly uncovered edge matches the neighboring gi');
    assert.deepEqual(pixel(19,12), [0,0,0,0], 'the same edge over open air remains transparent');
    assert.deepEqual(pixel(11,5), [0,0,0,0], 'the interior of the opaque hand needs no fill');
    assert.deepEqual(pixel(21,5), [0,0,0,0], 'the existing opponent surface needs no fill');
  }
});

test('both standing cameras shorten the visible fingers around their registered wrist pivots', async () => {
  const sharp = loadSharp();
  // Wrist pixels from the native skeleton and visible fingertip edges from the unfitted Celeste frame.
  const probes = {
    standing: {lead:[[611,409,708,401], [546,468,637,487]], other:[[1024,459,928,475], [962,417,870,413]]},
    'standing-front': {lead:[[677,464,750,496], [705,528,768,516]], other:[[991,484,949,520], [883,449,833,452]]},
  };
  for (const [camera, roles] of Object.entries(probes)) {
    for (const [role, samples] of Object.entries(roles)) {
      const {hands} = standingCameras[camera].bodyFits[role];
      assert.deepEqual(hands.map(hand => hand.wrist.map(Math.round)), samples.map(row => row.slice(0, 2)));
      const offsets = new Map();
      addStandingHands(hands, (x, y, dx, dy) => {
        if (samples.some(([wx, wy]) => x === wx && y === wy)) offsets.set(x+','+y, Math.hypot(dx, dy));
      });
      const frames = await Promise.all(['', 'feminine/'].map(prefix => sharp(readFileSync(new URL(
        `../public/assets/unreal-positions/${camera}/${prefix}hair-bases/celeste/${role}-base.webp`, import.meta.url
      ))).raw().toBuffer()));
      for (const [wx, wy, tipX, tipY] of samples) {
        const name = `${camera} ${role} wrist ${wx},${wy}`;
        assert.ok(offsets.get(wx+','+wy) < 0.1, name+' stays at its native joint');
        const wristPixel = 3*(wy*1620+wx);
        for (let i = wristPixel; i < wristPixel+3; i++) {
          assert.ok(Math.abs(frames[0][i]-frames[1][i]) <= 5, name+' preserves the photographed wrist');
        }
        const spans = frames.map(pixels => {
          let farthest = 0;
          for (let y = tipY-6; y <= tipY+6; y++) {
            for (let x = tipX-7; x <= tipX+7; x++) {
              const i = 3*(y*1620+x);
              const r = pixels[i], g = pixels[i+1], b = pixels[i+2];
              if (r > 60 && r > 1.15*g && g >= .9*b) farthest = Math.max(farthest, Math.hypot(x-wx, y-wy));
            }
          }
          return farthest;
        });
        // A finger partly obscured by the near sleeve has a shorter visible edge change.
        assert.ok(spans[1] > spans[0]*.85 && spans[0]-spans[1] >= 2, name+' has a shorter visible fingertip span ' + spans);
      }
    }
  }
});

test('the chosen body fit changes the chest, waist and hips while preserving the scene outside torso and hands', async () => {
  const sharp = loadSharp();
  // The torso bounds were measured from the frame-zero shoulder and pelvis projections.
  const torsos = {
    standing: { lead:[221,263,371,377], other:[991,238,394,391] },
    'standing-front': { lead:[377,337,358,397], other:[878,306,298,309] },
  };
  for (const [camera, {bodyFits}] of Object.entries(standingCameras)) {
    const folder = new URL('../public/assets/unreal-positions/'+camera+'/',import.meta.url);
    for (const [role, {box, hands}] of Object.entries(bodyFits)) {
      assert.deepEqual(box, torsos[camera][role]);
      const [left,top,width,height] = box;
      const name=camera+' '+role;
      const material=(fit,layer) => sharp(readFileSync(new URL(
        (fit?'feminine/':'')+'hair-bases/celeste/'+role+'-'+layer+'.webp',folder)));
      const [normal,fitted]=await Promise.all([false,true].map(fit=>material(fit,'base').raw().toBuffer()));
      const outside = Buffer.from(fitted);
      for (const [x,y,w,h] of [box, ...hands.map(hand => hand.box)]) {
        for (let row = y; row < y+h; row++) {
          const start = 3*(row*1620+x);
          normal.copy(outside, start, start, start+3*w);
        }
      }
      assert.ok(outside.equals(normal), name+' changed outside its registered torso and hands');
      const jackets=await Promise.all([false,true].map(fit=>material(fit,'jacket').extractChannel('green').raw().toBuffer()));
      const [before,after]=jackets;
      for(const [region,low,high] of [['chest',.14,.38],['waist',.38,.72],['hip',.72,.95]]) {
        let folds=0, outline=0;
        for(let y=top+Math.round(height*low);y<top+Math.round(height*high);y++) {
          for(let x=left;x<left+width;x++) {
            const i=y*1620+x;
            if(Math.abs(after[i]-before[i])>6) folds++;
            if((after[i]>68)!==(before[i]>68)) outline++;
          }
        }
        assert.ok(folds>600 && outline>=3,name+' changes '+region+' fabric and contour ('+folds+', '+outline+')');
      }
      if(camera==='standing') {
        // The horizontal fold edges are visible on the outside of each athlete.
        // The left forearm covers the chest silhouette in this pose.
        const fromLeft=role==='lead';
        const edge=(pixels,y)=>{
          for (let i=0;i<width;i++) {
            const x=fromLeft?left+i:left+width-1-i;
            if(pixels[y*1620+x]>68) return x;
          }
          assert.fail(name+' missing gi edge at '+y);
        };
        const [waist,hips]=fromLeft?[449,519]:[442,515];
        const inward = y => (edge(after,y)-edge(before,y))*(fromLeft?1:-1);
        assert.ok(inward(waist)>=8 && inward(waist)<=18,name+' keeps a modest waist taper');
        assert.ok(inward(hips)>=2 && inward(hips)<=10,name+' draws the jacket hem closer to the seat');
      }
    }
  }
});

test('a replacement standing image or movie changes the shared release fingerprint', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'standing-media-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const directory of STANDING_MEDIA_DIRECTORIES) {
    mkdirSync(join(folder, directory.slice(1)), { recursive: true });
  }
  const body = join(folder, 'assets/unreal-positions/standing/base.webp');
  const movie = join(folder, 'assets/arena/dojo/standing_stance/fighter-side.mp4');
  writeFileSync(body, 'first standing pose');
  writeFileSync(movie, 'first stance movie');
  const first = standingMediaVersion(folder);
  assert.match(first, /^[a-f0-9]{16}$/);
  writeFileSync(body, 'first standing pose');
  assert.equal(standingMediaVersion(folder), first);
  writeFileSync(body, 'second standing pose');
  const second = standingMediaVersion(folder);
  assert.notEqual(second, first);
  writeFileSync(movie, 'second stance movie');
  const third = standingMediaVersion(folder);
  assert.notEqual(third, second);
  writeFileSync(join(folder, 'assets/unreal-athlete/feminine/belt.webp'), 'new waist fit');
  assert.notEqual(standingMediaVersion(folder), third);
});

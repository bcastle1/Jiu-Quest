import assert from 'node:assert/strict';
import { join } from 'node:path';
import { defaultNpcs } from '../src/storage.js';
import { DEFAULT_STANCE } from '../src/unreal/stances.js';

export const stanceStage = '.unreal-clip-stage[data-kind="stance"]';

// Seed the rival's saved choice once so reloads exercise actual persistence.
export async function seedRivalStance(context, stance = DEFAULT_STANCE, saved = {}) {
  const npcs = defaultNpcs.map(npc => npc.id === 'npc-ryu' ? { ...npc, stance } : npc);
  await context.addInitScript(state => {
    if (!localStorage.getItem('jiuquest:v1')) localStorage.setItem('jiuquest:v1', JSON.stringify(state));
  }, { ...saved, npcs });
}

export async function selectStandingStill(page) {
  const button = page.getByRole('group', { name: 'Standing view', exact: true })
    .getByRole('button', { name: 'Your fighters', exact: true });
  if (await button.isVisible() && await button.getAttribute('aria-pressed') !== 'true') await button.click();
}

export async function waitForMovingStance(page, clip, scope = '.mat-window') {
  const selector = scope + ' ' + stanceStage;
  const first = await page.waitForFunction(({ selector, move, camera }) => {
    const stage = document.querySelector(selector), canvas = stage?.querySelector('canvas[data-frame]');
    return canvas && stage.dataset.move === move && stage.dataset.camera === camera &&
      canvas.dataset.ready === 'true' && { frame: Number(canvas.dataset.frame) };
  }, { selector, move: clip.moveId, camera: clip.camera }, { timeout: 30000 });
  const { frame } = await first.jsonValue();
  await page.waitForFunction(({ selector, frame }) => {
    const canvas = document.querySelector(selector)?.querySelector('canvas[data-frame]');
    return canvas && Number(canvas.dataset.frame) !== frame;
  }, { selector, frame }, { timeout: 10000 });
}

export async function watchStandingLoop(page, clip, motion) {
  if (motion) {
    const poses=(motion.keys ?? [{ startFrame:0, sourceFrame:0, wardrobe:motion.wardrobe }])
      .filter(pose=>pose.wardrobe?.bodyRoles && !pose.wardrobe.subjectMatte)
      .map(pose=>({start:pose.startFrame,source:pose.sourceFrame,roles:Object.values(pose.wardrobe.bodyRoles)}));
    await page.evaluate(async ({path,crop,poses,field,domain}) => {
      const photo = new Image();
      const resource = performance.getEntriesByType('resource').findLast(entry => new URL(entry.name).pathname === path);
      photo.src = resource?.name ?? path;
      await photo.decode();
      const probe = document.createElement('canvas');
      probe.width = 480; probe.height = 270;
      const stage = probe.getContext('2d',{willReadFrequently:true});
      const renderSize = document.createElement('canvas');
      const current = document.querySelector('.mat-window [data-kind="stance"] canvas[data-ready="true"]');
      renderSize.width=current.width;renderSize.height=current.height;
      renderSize.getContext('2d').drawImage(photo,0,0,current.width,current.height);
      stage.drawImage(renderSize,0,0,probe.width,probe.height);
      const room = stage.getImageData(0,0,probe.width,probe.height).data;
      const width=probe.width, height=probe.height, [left,top,w,h]=crop;
      const x0=Math.max(1,Math.floor(left*width/2560)),x1=Math.min(width-1,Math.ceil((left+w)*width/2560));
      const y0=Math.max(1,Math.floor(top*height/1440)),y1=Math.min(height-1,Math.ceil((top+h)*height/1440));
      const changed=new Uint8Array(width*height), stack=new Int32Array(width*height);
      // The opaque tatami photographs include long contact shadows. Use the
      // photographed body ownership and native motion to distinguish feet
      // from those shadows in the lower half. Hair remains sampled directly.
      const bodies=new Map();
      const photograph=async url=>{
        const photo=new Image();
        photo.src=performance.getEntriesByType('resource').findLast(row=>new URL(row.name).pathname===url)?.name ?? url;
        await photo.decode();
        return photo;
      };
      for (const pose of poses) {
        if (bodies.has(pose.source)) continue;
        stage.clearRect(0,0,width,height);
        for(const {url,box:[x,y,bw,bh]} of pose.roles) {
          stage.drawImage(await photograph(url),
            (left+x*w/domain[0])*width/2560,(top+y*h/domain[1])*height/1440,
            bw*w*width/(domain[0]*2560),bh*h*height/(domain[1]*1440));
        }
        bodies.set(pose.source,stage.getImageData(0,0,width,height).data);
      }
      const map=poses.length ? await photograph(field.atlas) : null;
      function movingFeet(frame) {
        if (!map) return null;
        const pose=poses.findLast(p=>p.start<=frame);
        if (!pose) return null;
        const body=bodies.get(pose.source);
        stage.clearRect(0,0,width,height);
        const {gridWidth:gw, gridHeight:gh, columns}=field;
        stage.drawImage(map,(frame%columns)*gw+.5,Math.floor(frame/columns)*gh+.5,gw-1,gh-1,
          left*width/2560,top*height/1440,w*width/2560,h*height/1440);
        const grid=stage.getImageData(0,0,width,height).data;
        return (x,y,offset)=>{
          const u=Math.round(x+(grid[offset]-128)*field.scale*w*width/(domain[0]*2560));
          const v=Math.round(y+(grid[offset+1]-128)*field.scale*h*height/(domain[1]*1440));
          return u>=0 && u<width && v>=0 && v<height && body[(v*width+u)*4+3]>12;
        };
      }
      const framing = {phases:new Set(), height, top:height, bottom:-1};
      framing.observe = canvas => {
        const feet=movingFeet(Number(canvas.dataset.frame));
        stage.drawImage(canvas,0,0,width,height);
        const rgba=stage.getImageData(0,0,width,height).data;
        for (let y=y0; y<y1; y++) for (let x=x0; x<x1; x++) {
          const p=y*width+x,i=p*4;
          changed[p]=(!feet || y<height/2 || feet(x,y,i)) && Math.max(Math.abs(rgba[i]-room[i]),Math.abs(rgba[i+1]-room[i+1]),Math.abs(rgba[i+2]-room[i+2]))>24;
        }
        // Discard isolated backdrop resampling errors; the actual heads and
        // feet form connected painted regions on the two people.
        for (let y=y0; y<y1; y++) for (let x=x0; x<x1; x++) {
          const seed=y*width+x;
          if (!changed[seed]) continue;
          stack[0]=seed; changed[seed]=0;
          let n=1,area=0,first=y,last=y;
          while(n) {
            const p=stack[--n], row=Math.floor(p/width);
            area++;first=Math.min(first,row);last=Math.max(last,row);
            for(const offset of [-width-1,-width,-width+1,-1,1,width-1,width,width+1]) {
              const at=p+offset;
              if(changed[at]) { changed[at]=0;stack[n++]=at; }
            }
          }
          if (area>=24) {framing.top=Math.min(framing.top,first);framing.bottom=Math.max(framing.bottom,last);}
        }
      };
      window.__standingFraming = framing;
    },{path:motion.background,crop:motion.crop,poses,field:motion.motion,domain:[motion.width,motion.height]});
  }
  const handle = await page.waitForFunction(({ frames, selector }) => {
    const canvas = document.querySelector(selector + ' canvas[data-ready="true"]');
    if (!canvas) return false;
    const frame = Number(canvas.dataset.frame);
    const watch = window.__standingLoop?.canvas === canvas ? window.__standingLoop :
      (window.__standingLoop = { canvas, peak:0 });
    watch.peak = Math.max(watch.peak, frame);
    const framing = window.__standingFraming;
    if (framing) {
      const phase = Math.floor(frame*12/frames);
      if (!framing.phases.has(phase)) {
        framing.phases.add(phase);
        framing.observe(canvas);
      }
    }
    if (watch.peak<frames*.82 || frame>=frames*.30 || (framing && framing.phases.size<6)) return false;
    const painted = framing && {head:framing.top*720/framing.height,foot:(framing.bottom+1)*720/framing.height,
      phases:framing.phases.size};
    return {peak:watch.peak,after:frame,...(painted?{painted}:{})};
  }, { frames:clip.frames, selector:'.mat-window ' + stanceStage }, { timeout:20000 + clip.durationSeconds*2000, polling:'raf' });
  const observed = await handle.jsonValue();
  await page.evaluate(() => { delete window.__standingLoop; delete window.__standingFraming; });
  if (motion) assert.ok(observed.painted.foot-observed.painted.head > 180,
    'The personalized fighters must occupy a measurable height against the native room');
  return observed;
}

// Read the pixels painted by the mounted canvas at the requested animation phase.
// Sampling in requestAnimationFrame also works for WebGL canvases whose back
// buffer is released after the browser composites the page.
export async function canvasFrame(page, scope, camera, frame, kind = 'stance', size = [540,360]) {
  const result = await page.waitForFunction(({ selector, camera, frame, size }) => {
    const stage = document.querySelector(selector), canvas = stage?.querySelector('canvas[data-frame]');
    if (!canvas || stage.dataset.camera !== camera || canvas.dataset.ready !== 'true' || Number(canvas.dataset.frame) !== frame) return false;
    const sample = document.createElement('canvas');
    [sample.width,sample.height] = size;
    const ctx = sample.getContext('2d');
    ctx.drawImage(canvas, 0, 0, sample.width, sample.height);
    return sample.toDataURL('image/png').split(',')[1];
  }, { selector: scope + ' .unreal-clip-stage[data-kind="' + kind + '"]', camera, frame, size }, { timeout: 30000, polling: 'raf' });
  const bytes = Buffer.from(await result.jsonValue(), 'base64');
  assert.ok(bytes.length > 10000, camera + ' frame ' + frame + ' contains the painted scene');
  return bytes;
}

// A greeting plays only once. Advance its ordinary browser animation clock
// in 16 ms steps so a busy renderer cannot skip the comparison phase.
export async function greetingFrames(page, frames, shot, size) {
  const pending = [...new Set(frames)].sort((a,b)=>a-b);
  assert.ok(pending.length && pending.every(frame=>Number.isInteger(frame) && frame>=0));
  const pictures = new Map(), last = pending.at(-1);
  if (shot) {
    await page.evaluate(() => {
      const prototype = HTMLImageElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(prototype,'src');
      const events = [];
      window.__standingRoomLoads = {events, restore:() => Object.defineProperty(prototype,'src',descriptor)};
      Object.defineProperty(prototype,'src',{...descriptor,set(value) {
        const match = new URL(value,location.href).pathname.match(/\/room\/greeting-(\d+)-dojo\.webp$/);
        if (match) {
          const current = document.querySelector('.mat-window [data-kind="moment"] canvas[data-frame]');
          events.push({source:Number(match[1]),frame:Number(current?.dataset.frame ?? 0)});
        }
        descriptor.set.call(this,value);
      }});
    });
  }
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(()=>Date.now()+250));
  try {
    await page.getByRole('button',{name:'Standing Start',exact:true}).click();
    const canvas = page.locator('.mat-window [data-kind="moment"] canvas[data-ready="true"]');
    await canvas.waitFor();
    const deadline = Date.now()+30000+last*1000;
    let previous = -1, unchanged = 0;
    while (Date.now()<deadline) {
      const displayed = Number(await canvas.getAttribute('data-frame',{timeout:3000}));
      unchanged = displayed === previous ? unchanged+1 : 0;
      previous = displayed;
      const next = pending[0];
      if (displayed===next) {
        pictures.set(next,await canvasFrame(page,'.mat-window','side',next,'moment',size));
        pending.shift();
        if (!pending.length) {
          if (shot) {
            const events = await page.evaluate(() => window.__standingRoomLoads.events);
            const middle = shot.keys.filter(key=>key.background!==shot.background);
            assert.deepEqual([...new Set(events.map(e=>e.source))],middle.map(key=>key.sourceFrame),
              'each native contact shadow loads in playback order');
            for (const {source,frame} of events) {
              const requested = shot.keys.findIndex(key=>key.sourceFrame===source);
              // The next tick can request its lookahead immediately before setting data-frame.
              const current = shot.keys.findLastIndex(key=>key.startFrame<=frame+1);
              assert.ok(requested<=current+2,'a mobile opener preloaded more than two future poses at frame '+frame);
            }
          }
          return pictures;
        }
      } else {
        assert.ok(displayed<next,'the personalized greeting skipped frame '+next);
      }
      // Image fetches and decode run in real time. Once a native pose is
      // waiting on those inputs, allow real work between virtual ticks.
      if (unchanged>2) await new Promise(done=>setTimeout(done,20));
      await page.clock.runFor(16);
    }
    assert.fail('The personalized greeting did not advance to frame '+pending[0]);
  } finally {
    if (shot) await page.evaluate(() => {window.__standingRoomLoads.restore();delete window.__standingRoomLoads;});
    await page.clock.resume();
  }
}

export async function greetingFrame(page, frame) {
  return (await greetingFrames(page,[frame])).get(frame);
}

// The 7×7 samples are clear of both fighters in the registered native poses.
// One patch darkens under the advancing stance and the other returns to light.
export async function verifyGreetingFloor(sharp, shot, frames, neutral) {
  const width = 540, height = 360;
  const last = shot.frames - 1;
  const poses = [0, 45, last].map(frame => shot.keys.findLast(pose => pose.startFrame <= frame));
  assert.equal(poses[0].background, shot.background);
  assert.equal(poses[2].background, shot.background);
  assert.notEqual(poses[1].background, shot.background);
  const floor = await Promise.all(poses.map(pose => sharp(join('public', pose.background))
    .resize(width, height, {fit:'fill'}).removeAlpha().raw().toBuffer()));
  const scenes = await Promise.all([0, 45, last].map(frame =>
    sharp(frames.get(frame)).removeAlpha().raw().toBuffer()));
  const sample = (pixels, cx, cy) => {
    const rgb = [0, 0, 0];
    for (let y = cy-3; y <= cy+3; y++) for (let x = cx-3; x <= cx+3; x++) {
      const i = (y*width+x)*3;
      for (let c=0; c<3; c++) rgb[c] += pixels[i+c]/49;
    }
    return rgb;
  };
  const distance = (a, b) => Math.max(...a.map((v, channel) => Math.abs(v-b[channel])));
  return [[311,313],[159,300]].map(([x,y]) => {
    const room = floor.map(picture => sample(picture, x, y));
    const actual = scenes.map(picture => sample(picture, x, y));
    const idle = sample(neutral, x, y);
    assert.ok(distance(room[0],room[1]) > 25, 'the photographed shadow moves across the sampled mat');
    actual.forEach((value, index) => assert.ok(distance(value, room[index]) < 8,
      'the painted floor matches the native room at phase '+[0,45,last][index]+' on '+[x,y]));
    assert.ok(distance(actual[0], idle)<5 && distance(actual[2], idle)<5,
      'the greeting starts and ends on the neutral scene’s contact shadow');
    return {x, y, room, actual, idle};
  });
}

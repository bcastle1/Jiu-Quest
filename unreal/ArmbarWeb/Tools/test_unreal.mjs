import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';
import {mkdir,writeFile} from 'node:fs/promises';

const local = name=>fileURLToPath(new URL('../Local/'+name,import.meta.url));
await mkdir(local(''), { recursive:true });
const url = process.argv[2] || 'http://127.0.0.1:8959/index.html';
const browser = await chromium.launch({channel:'msedge',headless:true,args:['--enable-gpu']});
const errors=[], samples=[];
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  page.context().on('response', r => {
    if (r.status() >= 400) errors.push(r.status()+' '+r.url());
  });
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{
    const t=m.text();
    if (/PAGE ISOLATION|PAGE UNSUPPORTED|failed|error|UE_RUN READY/i.test(t)) console.log(t.slice(0,300));
    if(m.type()==='error'||t.includes('UE_RUN ERROR'))errors.push(t.slice(0,200));
    const match=/JQ_HUD (\d+) ([\d.]+) (\d+) ([01])/.exec(t);
    if(match) samples.push({ms:+match[2], frame:+match[3], playing:match[4]==='1'});
  });
  const wait=async check=>{
    const start=Date.now();
    while(!check(samples.at(-1))){
      if (Date.now()-start>90000 || errors.length) {
        await page.screenshot({path:local('unreal-error.png')});
        throw new Error(JSON.stringify({latest:samples.at(-1),errors, message:await page.locator('body').innerText()}));
      }
      await page.waitForTimeout(50);
    }
  };
  // Leave a rendered frame between releasing one button and pressing the next.
  const click=async (x,y)=>{
    await page.mouse.move(x,y);
    await page.waitForTimeout(100);
    await page.mouse.click(x,y,{delay:140});
    await page.waitForTimeout(170);
  };
  const shot=async name=>{
    await page.waitForTimeout(250);
    return page.screenshot({path:local(name+'.png'),clip:{x:140,y:100,width:1160,height:680}});
  };
  await page.goto(url,{waitUntil:'commit'});
  await wait(s=>s?.playing && s.frame>20);
  if (new URL(url).pathname === '/armbar/') {
    assert.equal(await page.locator('#canvas').getAttribute('data-profile-heads'), 'original|tuya');
    assert.equal(await page.evaluate(()=>crossOriginIsolated), true);
    assert.equal(await page.evaluate(async ()=>(await navigator.serviceWorker.ready).scope), url);
    assert.equal(await page.evaluate(async ()=>!!await navigator.serviceWorker.getRegistration('/')), false);
  }
  await click(77,862);
  await wait(s=>s&&!s.playing);
  const paused=samples.at(-1).frame;
  await page.keyboard.press('ArrowRight',{delay:120});
  await wait(s=>s?.frame===paused+1);
  await page.keyboard.press('ArrowLeft',{delay:100});
  await wait(s=>s?.frame===paused);
  const original = await shot('unreal-pause');
  await page.mouse.move(610,470);await page.mouse.down();
  await page.mouse.move(1050,345,{steps:16});await page.mouse.up();
  const orbit = await shot('unreal-orbit');
  assert(!original.equals(orbit),'Camera did not rotate');
  await page.mouse.wheel(0,-120);
  const zoom = await shot('unreal-zoom');
  assert(!orbit.equals(zoom),'Camera did not zoom');
  await click(468,862);
  const reset=await shot('unreal-fit');
  assert(!zoom.equals(reset),'Fit view did not reset');
  await click(344,862);
  await page.screenshot({path:local('unreal-rate.png')});
  await click(205,862);
  console.log('after replay',samples.slice(-3));
  await wait(s=>s?.playing && s.frame<paused);
  const start=samples.at(-1);
  await wait(s=>s?.playing && s.ms>start.ms+1400);
  const playing=samples.at(-1);
  const rate=1000*(playing.frame-start.frame)/(playing.ms-start.ms);
  assert(Math.abs(rate-12)<2,'Half speed does not match the 24 fps animation');
  await page.keyboard.press('Space',{delay:140});
  await wait(s=>s&&!s.playing);
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(800);
  await page.screenshot({path:local('unreal-portrait.png')});
  const report={paused,stepBackAndForward:true,orbit:true,zoom:true,fit:true,replay:true,halfSpeedSamplesPerSecond:rate,errors};
  assert.deepEqual(errors,[]);
  await writeFile(local('controls.json'),JSON.stringify(report,null,2));
  console.log(report);
}finally{await browser.close();}

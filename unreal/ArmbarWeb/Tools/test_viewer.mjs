import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const dest = name => fileURLToPath(new URL('../Local/'+name,import.meta.url));
const browser = await chromium.launch({ channel: 'msedge', headless:true, args:['--enable-gpu'] });
const report = {renderer:'Three.js WebGL 2, local reference',browser:browser.version(), testedAt:new Date().toISOString()};
try {
  const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'no-preference'});
  const errors = [];
  page.on('pageerror',e=>{console.error(e);errors.push(e.message);});
  page.on('console',e=>{ if (e.type()==='error') {console.error(e.text());errors.push(e.text());} });
  page.on('response',r=>{if (!r.ok()) console.error(r.url(),r.status());});
  await page.goto('http://127.0.0.1:'+(process.env.JQ_PREVIEW_PORT||8760)+'/');
  await page.waitForFunction(()=>window.armbarMetrics?.firstFrameMs>0,null,{timeout:30000});
  report.hardware = await page.evaluate(async()=>{
    const gl = document.querySelector('canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = await navigator.gpu?.requestAdapter();
    return {webgl:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'Unknown',webgpu:!!gpu,
      webgpuAdapter:gpu?.info?.description||gpu?.info?.architecture||'Unknown', dpr:devicePixelRatio};
  });
  await page.waitForTimeout(14000);
  const {intervals, ...info} = await page.evaluate(()=>window.armbarMetrics);
  assert.ok(intervals.length>5);
  const sorted = [...intervals].sort((x,y)=>x-y);
  report.desktop = {...info, viewport:page.viewportSize(), intervalCount:intervals.length,
    meanFps:1000*intervals.length/intervals.reduce((a,b)=>a+b), p95FrameMs:sorted[Math.floor(sorted.length*.95)]};
  console.log(JSON.stringify(report));
  const seek = async n=>{
    await page.locator('#position').evaluate((e,n)=>{e.value=n;e.dispatchEvent(new Event('input'));},n);
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.equal(await page.locator('#position').inputValue(),String(n));
  };
  for (const frame of [1,80,150,220,321]){
    await seek(frame);
    await page.screenshot({path:dest('frame-'+frame+'.jpg'),quality:89});
  }
  await page.locator('#back').click();
  assert.equal(await page.locator('#position').inputValue(),'320');
  await page.locator('#forward').click();
  assert.equal(await page.locator('#position').inputValue(),'321');
  await page.locator('#loop').click();
  await page.locator('#play').click();
  await page.waitForFunction(()=>document.querySelector('#play').ariaLabel==='Play');
  await page.locator('#top').click();
  await page.screenshot({path:dest('overhead.jpg'),quality:90});
  await page.locator('#side').click();
  await page.locator('#orbit').click();
  assert.equal(await page.locator('#orbit').getAttribute('aria-pressed'),'true');
  await page.mouse.move(500,420);await page.mouse.down();await page.mouse.move(830,380,{steps:6});await page.mouse.up();
  assert.equal(await page.locator('#orbit').getAttribute('aria-pressed'),'false');
  await page.locator('#fit').click();
  await page.setViewportSize({width:390,height:844});
  await seek(250);
  await page.screenshot({path:dest('portrait.jpg'),quality:88});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await page.locator('[data-rate="0.25"]').click();await page.locator('#play').click();
  await page.waitForTimeout(1000);
  assert.ok(Number(await page.locator('#position').inputValue())>250);
  assert.deepEqual(errors,[]);
  report.interactionChecks='passed, including 390 x 844 desktop viewport emulation';
  await writeFile(dest('reference-report.json'),JSON.stringify(report,null,2));
} finally { await browser.close(); }

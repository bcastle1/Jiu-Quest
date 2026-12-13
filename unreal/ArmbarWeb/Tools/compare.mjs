// Run both local servers first. Pass "three" or "unreal" to run just one.
import assert from 'node:assert/strict';
import {copyFile, mkdir, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const urls = {
  three: `http://127.0.0.1:${process.env.JQ_PREVIEW_PORT || 8760}/?compare=1`,
  unreal: `http://127.0.0.1:${process.env.JQ_UE_PORT || 8959}/index.html${process.env.JQ_UE_DEBUG === '1' ? '?debug=1' : ''}`,
};
const viewport = {width:1440, height:900};
const frames = [1,80,150,220,275,321];
const file = name => fileURLToPath(new URL('../Local/comparison/' + name, import.meta.url));
const repeat = process.argv[2]==='--repeat';
const selected = process.argv.length > 2 && !repeat ? process.argv.slice(2) : Object.keys(urls);
assert(selected.every(k => Object.hasOwn(urls, k)), 'Usage: node Tools/compare.mjs [three|unreal]');
await mkdir(file(''), {recursive:true});

async function measure(browser, name) {
  const ue = name === 'unreal';
  const context = await browser.newContext({viewport, deviceScaleFactor:1, reducedMotion:'no-preference'});
  const page = await context.newPage();
  const trace = await context.newCDPSession(page);
  const presented = [];
  trace.on('Tracing.dataCollected', ({value}) => {
    for (const e of value) if (e.name==='Display::FrameDisplayed' && e.ph==='I') presented.push(e.ts/1000);
  });
  const samples = [], requests = [], errors = [];
  const report = {url:urls[name], browser:browser.version(), viewport, started:new Date(), errors};
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    const text = m.text();
    if (ue && /UE_RUN |JQ_HUD|WebGPU|error|failed/i.test(text)) console.log(text.slice(0,250));
    if (/UE_RUN ERROR/.test(text) || m.type() === 'error') errors.push(text.slice(0, 500));
    const match = /JQ_HUD (\d+) ([\d.]+) (\d+) ([01])/.exec(text);
    if (match) samples.push({draw:+match[1], ms:+match[2], frame:+match[3],
      playing:match[4] === '1', timestamp:m.timestamp()});
  });
  // Include worker downloads. Skip service-worker replay of an already counted response.
  context.on('requestfinished', request => {
    if (!request.url().startsWith(new URL(urls[name]).origin + '/')) return;
    requests.push((async () => {
      const response = await request.response();
      if (response?.fromServiceWorker()) return null;
      const sizes = await request.sizes().catch(() => null);
      return {path:new URL(request.url()).pathname, status:response?.status(),
        bytes:sizes?.responseBodySize ?? Number(response?.headers()['content-length'] ?? NaN)};
    })());
  });
  const wait = async (condition, timeout, label) => {
    const start = Date.now();
    while (!condition()) {
      if (Date.now()-start > timeout || errors.some(x => x.includes('UE_RUN ERROR')))
        throw Error(`Waiting for ${label}. ${errors.join(' ')}`);
      await page.waitForTimeout(100);
    }
  };
  const shot = tag => page.screenshot({path:file(`../compare-${name}-${tag}.png`), timeout:10000});
  try {
    await trace.send('Performance.enable');
    await trace.send('Tracing.start', {categories:'-*,disabled-by-default-display.framedisplayed',transferMode:'ReportEvents'});
    const nav = await page.goto(urls[name], {waitUntil:'domcontentloaded',timeout:90000});
    assert.equal(nav.status(), 200);
    if (ue) {
      await wait(() => samples.length, 180000, 'first Unreal draw');
      const first = samples[0];
      report.firstFrameMs = first.timestamp - await page.evaluate(() => performance.timeOrigin);
      report.frameSource = 'Unreal DrawHUD calls on gameplay frames';
      await wait(() => samples.some(s => !s.playing && s.frame === 321), 60000, 'Unreal playback end');
      const last = samples.find(s => !s.playing && s.frame === 321);
      report.elapsedMs = last.ms - first.ms;
      report.drawIntervals = last.draw - first.draw;
      report.engineSamples = samples.slice();
      assert(first.playing && first.frame < 321 && report.elapsedMs > 0);
    } else {
      await page.waitForFunction(() => window.armbarMetrics?.firstFrameMs > 0);
      await page.waitForFunction(() => window.armbarMetrics.intervals.reduce((a,b)=>a+b,0) >= 13375);
      const {firstFrameMs, intervals} = await page.evaluate(() => window.armbarMetrics);
      report.firstFrameMs = firstFrameMs;
      report.frameSource = 'Three.js renderer.render calls during playback';
      report.elapsedMs = report.drawIntervals = 0;
      while (report.elapsedMs < 13375) report.elapsedMs += intervals[report.drawIntervals++];
    }
    report.meanFps = 1000 * report.drawIntervals / report.elapsedMs;
    const traced = new Promise(resolve=>trace.once('Tracing.tracingComplete',resolve));
    await trace.send('Tracing.end');
    await traced;
    const navTime = (await trace.send('Performance.getMetrics')).metrics.find(m=>m.name==='NavigationStart').value*1000;
    // Count compositor events in a common 12-second window after the first second.
    const from = navTime+report.firstFrameMs+1000;
    const middle = presented.filter(t=>t>=from && t<from+12000).sort((a,b)=>a-b);
    if (middle.length>2) {
      const gaps = middle.slice(1).map((t,i)=>t-middle[i]).sort((a,b)=>a-b);
      report.compositorFps = middle.length/12;
      report.p95GapMs = gaps[Math.floor(.95*gaps.length)];
      report.windowSpanMs = middle.at(-1)-middle[0];
    }
    report.responses = (await Promise.all(requests)).filter(Boolean);
    report.encodedBodyBytes = report.responses.reduce((n,r) => n+r.bytes, 0);
    report.graphics = await page.evaluate(async ue => {
      const canvas = [...document.querySelectorAll('canvas')].sort((a,b) =>
        b.clientWidth*b.clientHeight - a.clientWidth*a.clientHeight)[0];
      const bounds = canvas.getBoundingClientRect();
      const gl = !ue && canvas.getContext('webgl2');
      const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      const adapter = await navigator.gpu?.requestAdapter();
      return {canvas:[canvas.width,canvas.height], viewportCss:[innerWidth,innerHeight], dpr:devicePixelRatio,
        canvasCss:[bounds.width,bounds.height], originCss:[bounds.x,bounds.y],
        webgl:ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null,
        defaultWebGPU:adapter?.info?.description || adapter?.info?.architecture, isolated:crossOriginIsolated};
    }, ue);
    // Scrub only after measurement so screenshot encoding never depresses playback FPS.
    for (const frame of frames) {
      if (ue) {
        const {canvas:[width,height], originCss:[x,y], canvasCss:[w,h]} = report.graphics;
        const scale = Math.min(width/320, Math.max(.8, Math.min(2.5, height/720)));
        const margin = 16*scale;
        // Aim slightly past either endpoint so fractional CSS coordinates clamp cleanly.
        const t = (frame === 1 ? -.5 : frame-.5)/320;
        const before = samples.length;
        await page.mouse.click(x+(margin+(width-2*margin)*t)*w/width, y+h-67*scale*h/height, {delay:150});
        await wait(() => samples.slice(before).some(s => !s.playing && s.frame === frame), 4000, 'frame '+frame);
      } else {
        await page.locator('#position').evaluate((input,n) => {
          input.value = n;
          input.dispatchEvent(new Event('input'));
        }, frame);
        assert.equal(await page.locator('#position').inputValue(), String(frame));
      }
      await page.waitForTimeout(250);
      await shot(frame);
    }
    report.verifiedFrames = frames;
    console.log(name, {meanFps:report.meanFps, compositorFps:report.compositorFps, p95GapMs:report.p95GapMs, firstFrameMs:report.firstFrameMs,
      encodedBodyBytes:report.encodedBodyBytes, graphics:report.graphics, errors});
  } catch (error) {
    report.failure = error.message;
    report.lastEngineSample = samples.at(-1);
    await shot('failure').catch(() => {});
    throw error;
  } finally {
    await writeFile(file(name+'.json'), JSON.stringify(report,null,2));
    await context.close();
  }
}

for (let trial=1; trial<=(repeat?3:1); ++trial) {
  const browser = await chromium.launch({channel:'msedge', headless:true, args:['--enable-gpu']});
  try {
    for (const name of trial===2?[...selected].reverse():selected) {
      await measure(browser,name);
      if(repeat) await copyFile(file(name+'.json'),file(name+'-'+trial+'.json'));
    }
  } finally { await browser.close(); }
}

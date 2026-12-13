import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const local = name => new URL('../Local/' + name, import.meta.url);
const load = async id => JSON.parse(await readFile(local('comparison/' + id + '.json'), 'utf8'));
const trials = process.argv.includes('--three-runs') ? 3 : 1;
async function summary(id) {
  const results = await Promise.all(Array.from({length:trials},(_,i)=>load(trials===1?id:id+'-'+(i+1))));
  const stats = {...results.at(-1)};
  for(const run of results) {
    assert.equal(run.browser,stats.browser);
    assert.deepEqual(run.graphics.canvas,stats.graphics.canvas);
    assert.deepEqual(run.verifiedFrames,stats.verifiedFrames);
    assert(!run.failure && !run.errors.length && run.windowSpanMs>11500);
  }
  for (const k of ['meanFps','compositorFps','firstFrameMs','encodedBodyBytes','p95GapMs']) {
    const values = results.map(r=>r[k]).sort((a,b)=>a-b);
    assert(values.every(v=>Number.isFinite(v)&&v>0));
    stats[k] = values[Math.floor(trials/2)];
  }
  console.log(id,stats.compositorFps,stats.meanFps,stats.firstFrameMs,stats.encodedBodyBytes,stats.p95GapMs);
  return stats;
}
const three = await summary('three');
const unreal = await summary('unreal');
const views = [{name:'Three.js',id:'three',stats:three}, {name:'Unreal 5.9',id:'unreal',stats:unreal}];
const frames = three.verifiedFrames.filter(n => unreal.verifiedFrames.includes(n));
assert(frames.length && three.browser === unreal.browser);
assert.deepEqual(three.viewport,unreal.viewport);
assert.deepEqual(three.graphics.canvas,unreal.graphics.canvas);
const shots = {};
for (const {id,stats} of views) {
  assert(!stats.failure && stats.meanFps>0 && stats.firstFrameMs>0);
  shots[id] = {};
  for (const n of frames) {
    const bytes = await readFile(local(`compare-${id}-${n}.png`));
    shots[id][n] = 'data:image/png;base64,' + bytes.toString('base64');
  }
}
const card = ({id,name,stats:s}) => `
<article>
  <div class="bar"><h2>${name}</h2><a href="http://127.0.0.1:${id==='three'?'8760/?compare=1':'8959/index.html'}" target="_blank" rel="noopener">Open 3D view ↗</a></div>
  <img id="${id}" alt="${name} paused frame">
  <dl>
    <div><dt>Browser output</dt><dd>${s.compositorFps.toFixed(1)} <small>FPS</small></dd></div>
    <div><dt>First draw</dt><dd>${(s.firstFrameMs/1000).toFixed(2)} <small>s</small></dd></div>
    <div><dt>Received</dt><dd>${s.encodedBodyBytes>0?(s.encodedBodyBytes/1e6).toFixed(1)+' <small>MB</small>':'—'}</dd></div>
  </dl>
  <p>95% of frame intervals were under ${s.p95GapMs.toFixed(1)} ms. The renderer averaged ${s.meanFps.toFixed(1)} draws per second.</p>
</article>`;
const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>JiuQuest • Armbar comparison</title>
<link rel="icon" href="data:,">
<style>
*{box-sizing:border-box}body{margin:0;background:#0e1116;color:#f4f6fa;font:15px "Segoe UI",sans-serif}
main{margin:0 auto;max-width:1800px;padding:3.5vw}header,.bar,nav,dl{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
strong,small,a,output{color:#ffda87}strong{font-size:13px;letter-spacing:.17em}h1{margin:5px 0;font-size:clamp(29px,3vw,46px);letter-spacing:-.04em}h2{font-size:21px;margin:0}p{color:#b3bfca;line-height:1.6;margin:0}
nav{margin:24px 0 14px;justify-content:flex-start;gap:6px}button{border:1px solid #3d4550;background:#1e242d;color:#d9dee5;min-width:43px;padding:9px 12px;border-radius:7px;cursor:pointer;font:inherit}
button[aria-pressed=true]{background:#ffda87;color:#0e1116;border-color:#ffda87}nav span{margin-right:10px}a{font-size:14px;text-decoration:none}a:hover{text-decoration:underline}
section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
article{background:#181e25;border:1px solid #303945;border-radius:12px;overflow:hidden}
.bar,dl,article p{padding:15px 20px}img{display:block;width:100%;height:auto}dl{margin:0;justify-content:space-between;gap:8px}dt{color:#aebdcd;font-size:13px}dd{margin:3px 0 0;font:600 clamp(20px,1.9vw,34px) "Segoe UI",sans-serif;font-variant-numeric:tabular-nums}small{font-size:.58em}article p{padding-top:0;font-size:13px}
footer{margin:18px 0;max-width:1000px}footer p{font-size:14px;margin-bottom:8px}
@media(max-width:820px){section{grid-template-columns:1fr}.bar,dl{padding:11px 14px}article p{padding-left:14px}nav{gap:4px}button{padding:7px}}
</style>
<main>
<header><div><strong>JIUQUEST &nbsp; / &nbsp; LOCAL TEST</strong><h1>Straight arm lock</h1></div>
<p>321 frames at 24 fps &nbsp; · &nbsp; <output></output></p></header>
<nav aria-label="Choose a frame"><span>Frame</span>${frames.map(f=>'<button>'+f+'</button>').join('')}</nav>
<section>${views.map(card).join('')}</section>
<footer><p>Both views use the same two athletes and motion. Three.js uses the original textures. The Unreal prototype samples color at each vertex and moves the mesh on the CPU. The results describe these two builds.</p>
<p>${trials===3?'Median of three runs per version.':'One run per version.'} Each ran separately in a fresh headless Edge ${three.browser.split('.')[0]} session at ${three.viewport.width} × ${three.viewport.height}. Browser output counts frames the Edge compositor reported during seconds 1–13 of playback. The animation has 24 original poses per second. First draw measures time from navigation to the first scene draw. Received counts local response bodies with compression enabled.</p>
<p>The 3D links use the local servers. Drag to orbit and scroll to zoom. The stills above work offline.</p></footer>
</main>
<script>
const photos = ${JSON.stringify(shots)};
const frames = [...document.querySelectorAll('button')];
function show(button) {
  const n = button.textContent;
  for (const id of Object.keys(photos)) document.getElementById(id).src=photos[id][n];
  for (const b of frames) b.setAttribute('aria-pressed',String(button===b));
  document.querySelector('output').value=((n-1)/24).toFixed(2)+' s';
}
for(const b of frames)b.onclick=()=>show(b);
show(frames.find(b=>b.textContent==='80')||frames[0]);
</script></html>`;
await writeFile(local('Armbar comparison.html'),html);

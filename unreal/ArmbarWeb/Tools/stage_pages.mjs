// Stage only the files used by the browser from a Shipping build.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build, transformWithEsbuild } from 'vite';
import { viewerWardrobe } from './repack_wardrobe.mjs';

const viewerOnly = process.argv.includes('--viewer-only');
const archive = process.argv.slice(2).find(arg => arg !== '--viewer-only') || join(homedir(), 'JQRuntime/ArmbarWeb59/Archive/Wasm');
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const output = join(repo, 'public/armbar');
const digest = (bytes, algorithm = 'sha1') => createHash(algorithm).update(bytes).digest('hex');
const read = name => readFileSync(join(archive, name), 'utf8');
const inventory = {};
function emit(name, data) {
  const bytes = Buffer.from(data);
  const path = join(output, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  inventory[name] = { bytes: bytes.length, sha256: digest(bytes, 'sha256') };
}
function replace(text, from, to) {
  assert.equal(text.split(from).length, 2, 'Review changed UE template near ' + from);
  return text.replace(from, () => to);
}
async function minify(js) {
  // Each page script shares global bindings with the other classic scripts.
  return (await transformWithEsbuild(js, 'player.js', {
    target: 'es2022', minify: true, sourcemap: false, legalComments: 'inline',
  })).code;
}

// A viewer-only release retains the exact reviewed player and wardrobe.
if (viewerOnly) {
  Object.assign(inventory, JSON.parse(readFileSync(join(repo, 'unreal/ArmbarWeb/pages.json'))));
  for (const [name, file] of Object.entries(inventory)) {
    assert.equal(digest(readFileSync(join(output, name)), 'sha256'), file.sha256, name);
  }
} else stageGame();

function stageGame() {
  const moduleName = 'ArmbarWeb/Binaries/Wasm/ArmbarWeb-Wasm-Shipping.wasm';
  const files = JSON.parse(read('wasm-cache.json'));
  assert(files.some(f => f.url === moduleName));
  for (const file of files) {
    assert.match(file.url, /^(ArmbarWeb|Engine)\/[a-zA-Z0-9_.\/-]+$/);
    assert(!file.url.includes('..') && !file.parts && !file.body);
    const bytes = readFileSync(join(archive, file.url));
    assert.equal(bytes.length, file.size);
    assert.equal(digest(bytes), file.sha1);
    file.br = 0; // Pages serves ordinary files without the stage server's Brotli negotiation.
    if (file.url === moduleName) {
      // Use the loader's split-file mechanism for one compressed part. The
      // worker validates the decoded module against its original size and hash.
      const compressed = gzipSync(bytes, { level: 9 });
      const url = moduleName + '.gz.bin';
      file.parts = [{ url, sha1: digest(compressed), size: compressed.length }];
      file.br = compressed.length; // the loader uses this for on-wire progress
      emit(url, compressed);
    } else {
      emit(file.url, bytes);
    }
  }
  emit('wasm-cache.json', JSON.stringify(files, null, 2) + '\n');
  // The loader fetches this file outside both manifests. Publish only the
  // relative project name, never local paths or extra build arguments.
  const commandLine = read('UECommandLine.txt').trim();
  assert.equal(commandLine, '-project="../../../ArmbarWeb/ArmbarWeb.uproject"');
  emit('UECommandLine.txt', commandLine);
  for (const name of ['NOTICES.txt', 'wasm-manifest.json', 'wasm-tiers.json']) emit(name, read(name));
}
for (const script of ['compat', 'debug', 'gate', 'harness', 'loader', 'memory', 'play', 'prewarm', 'profile', 'strings']) {
  if (viewerOnly && script !== 'loader') continue;
  const name = 'wasm-' + script + '.js';
  let source = read(name);
  if (script === 'loader') {
    source = replace(source, 'const loaded = new Map();', 'const loaded = new Map(); window.jqDownloadFiles?.(byUrl, false);');
    source = replace(source, 'if (!added.length) return;', 'window.jqDownloadFiles?.(byUrl, true); if (!added.length) return;');
  }
  emit(name, await minify(source));
}
// Count the actual wire bytes of the single gzip part before decompression.
// Keep the engine's decoded progress messages unchanged for older clients.
let worker = replace(read('sw.js'), 'bodies.push(response.body);', `
    if (part.url.endsWith('.gz.bin')) {
      let loaded = 0, reported = 0;
      const meter = new TransformStream({
        transform(chunk, controller) {
          loaded += chunk.byteLength;
          if (!reported || loaded - reported >= 256 * 1024 || loaded === part.size) {
            post({ type: 'packed-progress', url, loaded, cached: false });
            reported = loaded;
          }
          controller.enqueue(chunk);
        }
      });
      bodies.push(response.body.pipeThrough(meter).pipeThrough(new DecompressionStream('gzip')));
    } else bodies.push(response.body);`);
const memoryHit = 'if (loaded && !(loaded.unstored && !stoppedPages.has(page))) {';
worker = replace(worker, memoryHit, memoryHit + ' report(url, entry.size, true);');
// Engine workers request byte ranges during startup. The stock cache tracks
// these as anonymous readers, which keeps a canceled tab's whole-file fetch
// alive. Reuse its manifest-to-tab association and abort range reads as well.
worker = replace(worker, 'const page = pageOf(event.clientId);',
  "const page = pageOf(event.clientId) || workerPage.get(event.clientId) || '';");
worker = replace(worker, 'const toNetwork = (url, range) => fetch(url, range ? { headers: { Range: range } } : {});', `
const toNetwork = (url, range, page) => {
  if (stoppedPages.has(page)) return Promise.resolve(Response.error());
  if (page && !pageAborts.has(page)) pageAborts.set(page, new AbortController());
  return fetch(url, { signal: pageAborts.get(page)?.signal, headers: range ? { Range: range } : {} });
};`);
worker = replace(worker, 'async function rangeNetwork(cache, key, url, range, entry, store = () => true)',
  'async function rangeNetwork(cache, key, url, range, entry, store, page)');
worker = replace(worker, 'async function slice(key, response, range, url, client) {',
  'async function slice(key, response, range, url, client) { const page = pageOf(client) || workerPage.get(client);');
worker = worker.replaceAll('rangeNetwork(cache, key, url, range, entry, storing)', 'rangeNetwork(cache, key, url, range, entry, storing, page)')
  .replaceAll('toNetwork(key, range)', 'toNetwork(key, range, page)');
emit('sw.js', await minify(worker));

const studies = JSON.parse(readFileSync(join(repo, 'src/unreal/techniqueStudies.json')));
const original = JSON.parse(readFileSync(join(repo, 'src/unreal/straightArmLockFilm.json')));
const armFilms = Object.fromEntries(original.map(({performerSide: side, sha256}) =>
  [side, `/assets/unreal-films/straight-armlock/${side}-${sha256.slice(0, 12)}.mp4`]));
const film = '/assets/unreal-studies/straight-armlock-mount-fighter.mp4';
const titles = Object.fromEntries(studies.map(({slug, title}) => {
  assert.match(slug, /^[a-z0-9-]+$/);
  assert.match(title, /^[A-Za-z0-9 -]+$/);
  return [slug, title];
}));
// Keep arbitrary engine flags disabled. Send only an ID in the built catalogue
// and one role bit to the loader. No camera, motion or model URLs come from a link.
const selectTake = `
(() => {
  const titles = ${JSON.stringify(titles)};
  const query = new URLSearchParams(location.search);
  const key = query.get('technique');
  const study = Object.hasOwn(titles, key);
  const slug = study ? key : 'straight-armlock-mount';
  const name = study ? titles[slug] : 'Straight Arm Lock';
  const blue = query.get('performer') === 'opponent';
  const side = blue ? 'opponent' : 'fighter';
  const films = ${JSON.stringify(armFilms)};
  document.title = 'JiuQuest · ' + name;
  document.getElementById('cover-title').textContent = name;
  document.getElementById('canvas').setAttribute('aria-label', name + '. Drag to orbit, space to pause, R to replay, S for speed, F to fit, arrows to step.');
  document.getElementById('study-film').href = !study && query.get('studies') === 'off'
    ? films[side] : '/assets/unreal-studies/' + slug + '-' + side + '.mp4';
  window.ueExtraArgs = ['-JQTake=' + slug];
  if (blue) window.ueExtraArgs.push('-JQBlue');
  // The fragment stays local to this tab. Never accept raw command-line
  // arguments or paths. Wardrobe parts must exist in the packaged catalog.
  const cast = new URLSearchParams(location.hash.slice(1)).get('cast')?.split('~');
  const spec = /^(?:[a-z0-9-]{1,32}\\.){4}[a-f0-9]{6}\\.[0-4](?:\\.[a-f0-9]{6}){5}$/;
  if (cast?.length === 2 && cast.every(look => spec.test(look))) {
    window.jqProfilePair = cast;
    const pair = cast.map(look => look.split('.')[1] === 'shaved' ? 'shaved-' + look : look);
    window.ueExtraArgs.push('-JQPlayer=' + pair[0], '-JQRival=' + pair[1]);
  }
})();
`;
// Wire up the controls before the first external script. A slow connection
// can leave even the loader itself pending. The loader owns both the page
// fetch and the service worker's per-tab prefetch, including partially read files.
const exitViewer = `
(() => {
  function exit() {
    window.stopLoads?.('cancel');
    window.stopGame?.();
    window.stop();
    // Full 3D opens in a new tab. Direct visits may not allow window.close().
    window.close();
    if (!window.closed) location.replace('/');
  }
  document.getElementById('cancel-3d').addEventListener('click', exit);
  document.getElementById('close-3d').addEventListener('click', exit);
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.repeat) exit();
  });
})();
`;
const meter = readFileSync(new URL('./download_meter.js', import.meta.url), 'utf8');
// Bundle the actual Profile compositor for the standalone page. It also
// runs from a strict static server without the React app or Vite dev server.
const profile = await build({
  root: repo, configFile: false, publicDir: false, envFile: false, logLevel: 'error',
  build: {
    write: false, target: 'es2022', minify: 'esbuild',
    lib: { entry: fileURLToPath(new URL('./profile_shell.js', import.meta.url)), name: 'JQProfile', formats: ['iife'] },
  },
});
const [shell] = profile[0].output;
assert.equal(profile[0].output.length, 1);
emit('profile-heads.js', shell.code);
let html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
for (const [from, to] of [
  // Keep the portrait rotation prompt off the controls while scripts load.
  ['<html><head>', '<html class="any-orientation"><head>'],
  ['<title>ArmbarWeb</title>', '<title>JiuQuest · Straight Arm Lock</title><meta name="ue-orientation" content="any">'],
  ['name="ue-sw-isolation" content="0"', 'name="ue-sw-isolation" content="1"'],
  ['name="ue-query-args" content="safe"', 'name="ue-query-args" content="off"'],
  ['name="ue-browser-advice" content=""', 'name="ue-browser-advice" content="none"'],
  ...['ios', 'android', 'desktop'].map(os => [`name="ue-sound-${os}" content="1"`, `name="ue-sound-${os}" content="0"`]),
  ['name="apple-mobile-web-app-title" content="ArmbarWeb"', 'name="apple-mobile-web-app-title" content="JiuQuest"'],
  ['aria-label="ArmbarWeb"', 'aria-label="Straight Arm Lock. Space to pause, R to replay, S for speed, F to fit, arrows to step."'],
  ['<h1 id="cover-title">ArmbarWeb</h1>', '<h1 id="cover-title">Straight Arm Lock</h1>'],
  ['<div class="title"><h1', '<div class="title"><p class="brand">JIUQUEST &nbsp; / &nbsp; UNREAL 5.9</p><h1'],
  ['<pre id="error-text"></pre>', '<pre id="error-text"></pre><div class="row"><a id="study-film" class="button primary" href="' + film + '">Watch the film</a><a class="button" href="/">JiuQuest home</a></div>'],
  ['<div id="loader">', `<div id="download-panel">
        <div><span id="download-label" role="status">Preparing download…</span><strong id="download-percent">0%</strong></div>
        <progress id="download-meter" value="0" max="1" aria-label="3D animation download"></progress>
        <div><span id="download-amount">0.0 MB downloaded</span><span id="download-left">Checking size…</span></div>
        <p id="download-cache" hidden></p>
        <button id="cancel-3d" class="exit-3d" type="button">Cancel download</button>
      </div><div id="loader">`],
  ['<script src="wasm-strings.js"></script>', '<button id="close-3d" class="exit-3d" type="button">Close 3D</button>\n<script>' + exitViewer + '</script><script>' + meter + '</script><script>' + selectTake + '</script><script src="profile-heads.js"></script><script src="wasm-strings.js"></script>'],
  ['</head>', `<style>
    :root{--cover-top:#192733;--cover-bottom:#090d12;--title:#fff8e9;--accent:#f6d999;--paint:#e8c27a}
    #art h1{font-size:min(8cqh,6.6cqw);line-height:1.08;text-wrap:balance}
    .brand{font-size:clamp(11px,1.25vw,16px);font-weight:700;letter-spacing:.18em;color:var(--accent)}
    #cover:not(.unsupported) #art{background:radial-gradient(ellipse at 50% 30%,#1b3041,transparent 72%),var(--cover-bottom)}
    #cover.unsupported .brand,#cover.unsupported #steps{display:none}
    .exit-3d{position:fixed;z-index:6;min-height:44px;border:1px solid var(--paint);border-radius:10px;
      color:var(--accent);background:#101c27;font-weight:700;touch-action:manipulation}
    #steps,#loader{display:none}
    #cover:not(.unsupported) #art .title{top:50%;transform:translateY(-50%)}
    #download-panel{margin:clamp(12px,4cqh,32px) auto 0;width:min(440px,calc(100cqw - 36px));
      color:#c7d4df;font:500 clamp(13px,3.5cqw,16px)/1.4 system-ui,sans-serif;font-variant-numeric:tabular-nums}
    #download-panel>div{display:flex;justify-content:space-between;gap:4px;flex-wrap:wrap}
    #download-panel>div:first-child{color:#fff8e9;font-weight:650;font-size:1.08em}
    #download-percent{color:var(--accent)}
    #download-meter{appearance:none;display:block;width:100%;height:12px;border:0;border-radius:8px;
      background:#304454;overflow:hidden;margin:12px 0}
    #download-meter::-webkit-progress-bar{background:#304454}
    #download-meter::-webkit-progress-value{background:var(--paint)}
    #download-meter::-moz-progress-bar{background:var(--paint)}
    #download-cache{font-size:.9em;margin:6px 0 0}
    #cancel-3d{position:relative;margin-top:clamp(12px,4cqh,28px);min-width:11rem;white-space:nowrap}
    #cover.unsupported #download-panel,body[data-cover="failed"] #download-panel,body[data-cover="ended"] #download-panel,
    #cover:not([hidden]) ~ #close-3d{display:none}
    #close-3d{top:calc(56px + env(safe-area-inset-top));right:calc(12px + env(safe-area-inset-right));padding:8px 12px}
    @container (max-height:400px){.brand{display:none}#art h1{font-size:min(7cqh,5cqw)}}
    @container (max-height:260px){#art h1,#download-cache{display:none}}
  </style></head>`],
]) html = replace(html, from, to);
for (const [tag, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  html = replace(html, tag, '<script>' + await minify(script) + '</script>');
}
emit('index.html', html);
if (!viewerOnly) for (const [name, bytes] of viewerWardrobe(output)) emit(name, bytes);
writeFileSync(join(repo, 'unreal/ArmbarWeb/pages.json'), JSON.stringify(inventory, null, 2) + '\n');
console.log('Staged', Object.keys(inventory).length, 'files,', Object.values(inventory).reduce((n, f) => n + f.bytes, 0), 'bytes');

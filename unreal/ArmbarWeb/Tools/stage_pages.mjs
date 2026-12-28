// Stage only the files used by the browser from a Shipping build.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { transformWithEsbuild } from 'vite';
import { viewerWardrobe } from './repack_wardrobe.mjs';

const archive = process.argv[2] || join(homedir(), 'JQRuntime/ArmbarWeb59/Archive/Wasm');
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
for (const script of ['compat', 'debug', 'gate', 'harness', 'loader', 'memory', 'play', 'prewarm', 'profile', 'strings']) {
  const name = 'wasm-' + script + '.js';
  emit(name, await minify(read(name)));
}
const worker = replace(read('sw.js'), 'bodies.push(response.body);',
  "bodies.push(part.url.endsWith('.gz.bin') ? response.body.pipeThrough(new DecompressionStream('gzip')) : response.body);");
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
    const pair = cast.map(look => look.split('.')[1] === 'shaved' ? 'shaved-' + look : look);
    window.ueExtraArgs.push('-JQPlayer=' + pair[0], '-JQRival=' + pair[1]);
  }
})();
`;
let html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
for (const [from, to] of [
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
  ['<script src="wasm-strings.js"></script>', '<script>' + selectTake + '</script><script src="wasm-strings.js"></script>'],
  ['</head>', `<style>
    :root{--cover-top:#192733;--cover-bottom:#090d12;--title:#fff8e9;--accent:#f6d999;--paint:#e8c27a}
    #art h1{font-size:min(8cqh,6.6cqw);line-height:1.08;text-wrap:balance}
    .brand{font-size:clamp(11px,1.25vw,16px);font-weight:700;letter-spacing:.18em;color:var(--accent)}
    #cover:not(.unsupported) #art{background:radial-gradient(ellipse at 50% 30%,#1b3041,transparent 72%),var(--cover-bottom)}
    #cover.unsupported .brand,#cover.unsupported #steps{display:none}
    @container (max-height:540px){#steps li:not(.active){display:none}}
  </style></head>`],
]) html = replace(html, from, to);
for (const [tag, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  html = replace(html, tag, '<script>' + await minify(script) + '</script>');
}
emit('index.html', html);
for (const [name, bytes] of viewerWardrobe(output)) emit(name, bytes);
writeFileSync(join(repo, 'unreal/ArmbarWeb/pages.json'), JSON.stringify(inventory, null, 2) + '\n');
console.log('Staged', Object.keys(inventory).length, 'files,', Object.values(inventory).reduce((n, f) => n + f.bytes, 0), 'bytes');

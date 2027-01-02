// node unreal/ArmbarWeb/Tools/stage_lobby.mjs <lobby Shipping archive>/Wasm
// The two 5.9 builds share the reviewed web helpers and gzip cache worker.
// A separate worker scope keeps each project's file cache independent.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { transformWithEsbuild } from 'vite';

const archive = process.argv[2];
assert(archive && isAbsolute(archive), 'Supply the absolute path to the Shipping Wasm directory');
const root = fileURLToPath(new URL('../../../public/', import.meta.url));
const output = process.argv[3] ?? join(root, 'lobby/engine');
const read = name => readFileSync(join(archive, name), 'utf8');
const digest = bytes => createHash('sha1').update(bytes).digest('hex');
function emit(name, bytes) {
  const path = join(output, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}
function change(text, from, to) {
  assert.equal(text.split(from).length, 2, 'Review changed Unreal template near ' + from);
  return text.replace(from, () => to);
}
async function minify(source) {
  return (await transformWithEsbuild(source, 'lobby.js', {
    target: 'es2022', minify: true, sourcemap: false, legalComments: 'inline',
  })).code;
}

const args = read('UECommandLine.txt').trim();
assert.equal(args, '-project="../../../ArmbarWeb/ArmbarWeb.uproject"');
const files = JSON.parse(read('wasm-cache.json'));
const moduleName = 'ArmbarWeb/Binaries/Wasm/ArmbarWeb-Wasm-Shipping.wasm';
assert(files.some(file => file.url === moduleName));
for (const file of files) {
  assert.match(file.url, /^(ArmbarWeb|Engine)\/[a-zA-Z0-9_./-]+$/);
  assert(!file.url.includes('..') && !file.parts && !file.body);
  const bytes = readFileSync(join(archive, file.url));
  assert.equal(bytes.length, file.size);
  assert.equal(digest(bytes), file.sha1);
  file.br = 0;
  if (file.url === moduleName) {
    const packed = gzipSync(bytes, { level: 9 });
    const url = moduleName + '.gz.bin';
    file.parts = [{ url, sha1: digest(packed), size: packed.length }];
    file.br = packed.length;
    emit(url, packed);
  } else {
    emit(file.url, bytes);
  }
}
emit('UECommandLine.txt', args);
emit('wasm-cache.json', JSON.stringify(files, null, 2) + '\n');
for (const name of ['NOTICES.txt', 'wasm-manifest.json', 'wasm-tiers.json']) emit(name, read(name));
const bytes = files.reduce((sum, file) => sum + (file.br || file.size), 0);
emit('size.json', JSON.stringify({ bytes }) + '\n');
emit('sw.js', "importScripts('/armbar/sw.js');\n");

// On a first visit the frame inherits /lobby/isolate.js. Wait for the
// engine cache to take control before attempting to read compressed files.
let loader = change(read('wasm-loader.js').replaceAll('\r\n', '\n'), "mark('page');", "if (!window.jqHosted) return; mark('page');");
loader = change(loader, 'swScope = registration.scope;', `
  swScope = registration.scope;
  const controlsGame = () => navigator.serviceWorker.controller?.scriptURL === new URL(swUrl(), location.href).href;`);
loader = change(loader, 'if (!navigator.serviceWorker.controller) {\n          const active = registration.active;',
  'if (!controlsGame()) {\n          const active = registration.active;');
loader = change(loader, 'if (navigator.serviceWorker.controller) {\n          cached = true;',
  'if (controlsGame()) {\n          cached = true;');
// Uncached mode would request a .wasm file that only exists as a gzip part.
loader = change(loader, 'const earlyGame = pageMeta(\'ue-game\');',
  "if (!cached) return fail('The lobby cache could not start.'); const earlyGame = pageMeta('ue-game');");
emit('wasm-loader.js', await minify(loader));
// Keyboard and mouse events belong to the parent, including Esc to leave.
const play = read('wasm-play.js').replaceAll("$('canvas').focus();", '');
emit('wasm-play.js', await minify(play));

const bridge = readFileSync(new URL('../Viewer/lobby/bridge.js', import.meta.url), 'utf8');
let html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
for (const [from, to] of [
  ['<html><head>', '<html class="any-orientation"><head>'],
  ['<title>ArmbarWeb</title>', '<title>JiuQuest · Tournament</title><meta name="ue-orientation" content="any">'],
  ['name="ue-sw-isolation" content="0"', 'name="ue-sw-isolation" content="1"'],
  ['name="ue-query-args" content="safe"', 'name="ue-query-args" content="off"'],
  ['name="ue-start-gate" content="auto"', 'name="ue-start-gate" content="off"'],
  ['name="ue-mobile" content="warn"', 'name="ue-mobile" content="allow"'],
  ['name="ue-browser-advice" content=""', 'name="ue-browser-advice" content="none"'],
  ...['ios', 'android', 'desktop'].map(os => ['name="ue-sound-' + os + '" content="1"', 'name="ue-sound-' + os + '" content="0"']),
  ['name="apple-mobile-web-app-title" content="ArmbarWeb"', 'name="apple-mobile-web-app-title" content="JiuQuest"'],
  ['tabindex="0" aria-label="ArmbarWeb"', 'tabindex="-1" aria-label="Tournament lobby"'],
  ['<h1 id="cover-title">ArmbarWeb</h1>', '<h1 id="cover-title">Tournament lobby</h1>'],
  ['<script src="wasm-strings.js"></script>', '<script>' + bridge + '</script><script src="wasm-strings.js"></script>'],
  ['const query = new URLSearchParams(location.search);', 'const query = new URLSearchParams();'],
  ['</head>', `<style>
    html,body,canvas{width:100%;height:100%;padding:0!important;margin:0;overflow:hidden;background:#0d131c}
    #steps,#corner,#rotate,#notice,#loader,#status{display:none!important}
    #cover,#art{background:#0d131c}
    #art h1{font:600 16px system-ui;color:#d2bd96}
    body[data-cover=lifted] #cover{display:none}
  </style></head>`],
]) html = change(html, from, to);
for (const name of ['strings', 'profile', 'harness', 'gate', 'compat', 'prewarm']) {
  const file = 'wasm-' + name + '.js';
  assert.equal(await minify(read(file)), readFileSync(join(root, 'armbar', file), 'utf8'), 'Unreal web helper changed: ' + file);
  html = change(html, 'src="' + file + '"', 'src="/armbar/' + file + '"');
}
for (const [tag, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  html = change(html, tag, '<script>' + await minify(script) + '</script>');
}
emit('index.html', html);
console.log('Staged Unreal lobby in', output, 'with', bytes, 'bytes of game data.');

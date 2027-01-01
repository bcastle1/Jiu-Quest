import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import { pairedStudies } from '../src/data/rotoEdge.js';
import { readStudy, studyFrame } from '../src/unreal/studyHandoff.js';
import { viewerTake } from '../unreal/ArmbarWeb/Tools/repack_wardrobe.mjs';
import { load, mesh } from './helpers/studySurface.js';

const root = new URL('../public/armbar/', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const hash = (bytes, algo = 'sha1') => createHash(algo).update(bytes).digest('hex');
const inventory = JSON.parse(readFileSync(new URL('../unreal/ArmbarWeb/pages.json', import.meta.url)));

test('Full 3D keeps the widest throws and lowest finishes clear of the screen and timeline', () => {
  const stage = readFileSync(new URL('../unreal/ArmbarWeb/Source/ArmbarWeb/ArmbarStage.cpp', import.meta.url), 'utf8');
  const across = Number(stage.match(/const float Across = ([\d.]+)f /)?.[1]);
  const vertical = Number(stage.match(/const float Vertical = ([\d.]+)f /)?.[1]);
  // At 490 px the short-screen camera boost ends, while the HUD still
  // uses its minimum scale of .8. Square screens have the least side room.
  const top = 1 - 2 * 46 * .8 / 490, bottom = 1 - 2 * 83 * .8 / 490;
  const tangent = Math.tan(18.5 * Math.PI / 180);
  for (const [slug, frame, role, part] of [
    ['rear-takedown', 102, 1, 'body'],
    ['americana-armlock', 119, 1, 'hair-braided-updo'],
    ['elbow-escape-fish-hook', 320, 0, 'body'],
    ['straight-armlock-mount', 124, 0, 'pants'],
    ['triangle-choke', 241, 0, 'hair-straight-bangs'],
  ]) {
    const bytes = viewerTake(slug);
    const take = readStudy(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    const start = 104 + take.count * 16;
    assert.ok(bytes.subarray(start).equals(load('take-' + slug).subarray(start)), 'Preserve both poses');
    const { pose, camera: [x, y, z, r, yaw, pitch] } = studyFrame(take, frame);
    const surface = mesh(part);
    surface.skin(pose.subarray(role * 65 * 12));
    const p = surface.points;
    for (let i = 0; i < p.length; i += 3) {
      const dx = p[i] - x, dy = p[i+1] - y, dz = p[i+2] - z;
      const forward = dx * Math.cos(yaw) + dy * Math.sin(yaw);
      const depth = tangent * (forward * Math.cos(pitch) + dz * Math.sin(pitch));
      const side = dx * Math.sin(yaw) - dy * Math.cos(yaw);
      const height = (dz * Math.cos(pitch) - forward * Math.sin(pitch)) / (vertical * r - depth);
      assert.ok(Math.abs(side) < across * r - depth && height < top && height > -bottom, slug);
    }
  }
});

test('the armbar route contains the reviewed player files and no authoring assets', () => {
  const files = readdirSync(root, { recursive: true, withFileTypes: true });
  assert.equal(files.filter(f => !f.isDirectory()).length, Object.keys(inventory).length);
  for (const [name, file] of Object.entries(inventory)) {
    const bytes = read(name);
    assert.equal(bytes.length, file.bytes, name);
    assert.equal(hash(bytes, 'sha256'), file.sha256, name);
    assert.doesNotMatch(name, /debug\/|\.(?:map|pdb|glb|ma|mb|fbx|uproject)$/i);
  }
  const html = read('index.html').toString();
  assert.match(html, /name="ue-sw-isolation" content="1"/);
  assert.match(html, /name="ue-query-args" content="off"/);
  assert.equal(read('UECommandLine.txt').toString(), '-project="../../../ArmbarWeb/ArmbarWeb.uproject"');
  const [film] = gameplayClipViews('straight_armlock_mount', 'fighter');
  assert.ok(html.includes('href="' + film.video + '"'));
  for (const [, name] of html.matchAll(/<script src="([^"]+)"/g)) assert.ok(inventory[name], name);
});

test('Full 3D can exit before scripts arrive, during downloads and during playback', () => {
  const html = read('index.html').toString();
  assert.match(html, /<html class="any-orientation">/, 'No portrait prompt may cover Cancel while external scripts load');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const [tag, script] = scripts.find(([, text]) => text.includes('cancel-3d'));
  assert.ok(html.indexOf(tag) < html.indexOf('<script src='));
  assert.match(read('wasm-loader.js').toString(), /function stopLoads\(/);
  assert.match(read('wasm-play.js').toString(), /function stopGame\(/);
  const actions = [];
  const handlers = {};
  const window = {
    stop: () => actions.push('stop'),
    close: () => actions.push('close'),
    addEventListener: (key, handler) => { handlers[key] = handler; },
  };
  const location = { replace: path => actions.push(path) };
  const document = { getElementById: id => ({
    addEventListener(key, handler) {
      assert.equal(key, 'click');
      assert.ok(html.includes('<button id="' + id + '"'));
      handlers[id] = handler;
    },
  }) };
  runInNewContext(script, { window, document, location });
  handlers['cancel-3d']();
  assert.deepEqual(actions.splice(0), ['stop', 'close', '/']);
  window.stopLoads = why => actions.push(why);
  window.stopGame = () => actions.push('terminate');
  window.closed = true;
  for (const action of ['cancel-3d', 'close-3d', 'keydown']) {
    handlers[action]({ key: 'Escape' });
    assert.deepEqual(actions.splice(0), ['cancel', 'terminate', 'stop', 'close']);
  }
});

test('Full 3D counts compressed data, cache hits and graphics files once, including early messages', () => {
  const scripts = read('index.html').toString().matchAll(/<script>([\s\S]*?)<\/script>/g);
  const [, meter] = [...scripts].find(([, source]) => source.includes('jqDownloadFiles'));
  const window = {};
  const elements = {};
  const document = { getElementById: id => elements[id] ??= { setAttribute() {} } };
  let send;
  const navigator = { serviceWorker: { addEventListener(type, listener) {
    assert.equal(type, 'message');
    send = (url, loaded, cached = false, type = 'progress') => listener({ data: { type, url, loaded, cached } });
  } } };
  runInNewContext(meter, { document, window, navigator });
  const files = new Map([['module', { size: 15e6, br: 4e6 }], ['data', { size: 6e6 }]]);
  send('module', 2e6, false, 'packed-progress');
  send('module', 12e6);
  send('other', 50e6);
  window.jqDownloadFiles(files, false);
  assert.equal(elements['download-meter'].value, 0.2);
  assert.equal(elements['download-left'].textContent, '8.0 MB left');
  send('module', 1e6, false, 'packed-progress');
  send('data', 6e6, true);
  send('data', 6e6, true);
  assert.equal(elements['download-amount'].textContent, '2.0 MB downloaded');
  assert.equal(elements['download-cache'].textContent, '6.0 MB from this browser’s cache');
  files.set('shaders', { size: 2e6 });
  window.jqDownloadFiles(files, true);
  send('module', 4e6, false, 'packed-progress');
  assert.equal(elements['download-left'].textContent, '2.0 MB left');
  send('shaders', 2e6);
  assert.equal(elements['download-meter'].value, 1);
  assert.equal(elements['download-percent'].textContent, '100%');
  assert.equal(elements['download-left'].textContent, '0.0 MB left');
});

test('Full 3D selects the lesson and matching fallback film for each winner', () => {
  const scripts = read('index.html').toString().matchAll(/<script>([\s\S]*?)<\/script>/g);
  const [, selectTake] = [...scripts].find(([, script]) => script.includes('study-film'));
  const original = { slug: 'straight-armlock-mount', title: 'Straight Arm Lock', mode: '&studies=off' };
  for (const { slug, title, mode = '' } of [...pairedStudies, original]) {
    for (const side of ['fighter', 'opponent']) {
      const search = `?technique=${slug}&performer=${side}${mode}`;
      const film = {};
      const window = {};
      const document = { getElementById: id => id === 'study-film' ? film : { setAttribute() {} } };
      runInNewContext(selectTake, { URLSearchParams, location: { search, hash: '' }, window, document });
      assert.equal(document.title, 'JiuQuest · ' + title, search);
      assert.ok(window.ueExtraArgs.includes('-JQTake=' + slug), search);
      assert.equal(window.ueExtraArgs.includes('-JQBlue'), side === 'opponent', search);
      const [take] = gameplayClipViews(unrealClipMoveId(slug), side, search);
      assert.equal(film.href, take.video, search);
      for (const path of [take.video, take.poster].filter(Boolean)) {
        const file = statSync(new URL('..' + path, root));
        assert.ok(file.isFile() && file.size > 0, path);
      }
    }
  }
});

test('Full 3D gives only the shaved athlete a fitted face and retains their beard and pigment in both roles', () => {
  const scripts = read('index.html').toString().matchAll(/<script>([\s\S]*?)<\/script>/g);
  const [, selectTake] = [...scripts].find(([, script]) => script.includes('study-film'));
  const shaved = { look: 'unreal', athleteFace: 'omari', athleteHair: 'shaved', athleteHairStyled: true,
    athleteFacialHair: 'goatee', athleteSkinTone: '#f1c6a8' };
  const groomed = { ...shaved, athleteHairStyled: false, athleteSkinTone: '#120805' };
  for (const side of ['fighter', 'opponent']) {
    const [clip] = gameplayClipViews('straight_armlock_mount', side);
    for (const players of [[shaved, groomed], [groomed, shaved]]) {
      const { fragment, pair } = clip.appearance(...players);
      const location = { search: '?performer=' + side, hash: fragment };
      const window = {}, document = { getElementById: () => ({ setAttribute() {} }) };
      runInNewContext(selectTake, { URLSearchParams, location, window, document });
      const expected = pair.map((look, i) => players[i] === shaved ? 'shaved-' + look : look);
      assert.ok(window.ueExtraArgs.includes('-JQPlayer=' + expected[0]));
      assert.ok(window.ueExtraArgs.includes('-JQRival=' + expected[1]));
      assert.equal(window.ueExtraArgs.includes('-JQBlue'), side === 'opponent');
    }
  }
});

test('the compressed Unreal module and each asset match the staged loader hashes', () => {
  const files = JSON.parse(read('wasm-cache.json'));
  for (const asset of JSON.parse(read('wasm-manifest.json'))) {
    assert.equal(files.find(file => file.url === asset.url)?.sha1, asset.sha1, asset.url);
  }
  assert.equal(files.filter(f => f.parts).length, 1);
  for (const file of files) {
    let bytes;
    if (file.parts) {
      assert.match(file.url, /-Wasm-Shipping\.wasm$/);
      assert.equal(file.parts.length, 1);
      const [part] = file.parts;
      const packed = read(part.url);
      assert.equal(packed.length, file.br);
      assert.equal(hash(packed), part.sha1);
      bytes = gunzipSync(packed, { maxOutputLength: 160 * 1024 * 1024 });
      assert.equal(bytes.toString('hex', 0, 8), '0061736d01000000');
    } else bytes = read(file.url);
    assert.equal(bytes.length, file.size, file.url);
    assert.equal(hash(bytes), file.sha1, file.url);
  }
});

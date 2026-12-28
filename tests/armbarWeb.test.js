import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import { pairedStudies } from '../src/data/rotoEdge.js';

const root = new URL('../public/armbar/', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const hash = (bytes, algo = 'sha1') => createHash(algo).update(bytes).digest('hex');
const inventory = JSON.parse(readFileSync(new URL('../unreal/ArmbarWeb/pages.json', import.meta.url)));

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

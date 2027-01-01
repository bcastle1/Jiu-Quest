// The shipped viewer selects one face part per id, regardless of hairstyle.
// Give shaved looks their own fitted versions. Groomed faces must keep their
// original crown so their hair cards continue to meet the skin.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fitShavedCrown } from '../../../src/unreal/studyPlayer.js';
import { gunzipSync } from 'node:zlib';
import assets from '../../../src/unreal/studyAssets.json' with { type: 'json' };

const pak = 'ArmbarWeb/Content/Paks/ArmbarWeb-Wasm.pak';
const wardrobe = 'ArmbarWeb/Content/Playback/Wardrobe/';
const sha1 = data => createHash('sha1').update(data).digest('hex');
const files = root => readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(row => row.isFile()).map(row => join(row.parentPath, row.name).slice(root.length + 1).replaceAll('\\', '/')).sort();

function vertexCount(data) {
  const count = data.readUInt32LE();
  assert.equal(data.length, 8 + count * 52 + data.readUInt32LE(4) * 4);
  return count;
}

export function shave(data) {
  const count = vertexCount(data);
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3);
  // The inline renderer reflects Unreal's Y axis. Convert back after fitting.
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      const p = 8 + i * 52 + k * 4, sign = k === 1 ? -1 : 1;
      positions[3*i+k] = sign * data.readFloatLE(p);
      normals[3*i+k] = sign * data.readFloatLE(p+12);
    }
  }
  fitShavedCrown(positions, normals, 0, count);
  for (let i = 0; i < count; i++) {
    const p = 8 + i * 52;
    assert.ok(Number.isFinite(positions[3*i]));
    data.writeFloatLE(positions[3*i], p);
    for (let k = 0; k < 3; k++) {
      const normal = normals[3*i+k];
      assert.ok(Number.isFinite(normal));
      data.writeFloatLE(k === 1 ? -normal : normal, p + 12 + k*4);
    }
  }
  return data;
}

// The Full 3D timeline occupies up to 66 px of a 490 px high display.
// Give the lower player's hair room during the triangle finish. Start from
// the shared film track each time so another stage cannot add zoom twice.
export function viewerTake(slug) {
  const file = assets['take-' + slug];
  assert.ok(file, 'Unregistered technique ' + slug);
  const take = gunzipSync(readFileSync(new URL('../../../public/assets/study-cast/' + file, import.meta.url)));
  const frames = take.readUInt32LE(8);
  assert.equal(take.readUInt32LE(4), 2);
  assert.equal(take.length, 104 + frames * (16 + 134 * 48));
  if (slug === 'triangle-choke') {
    for (let f = 0; f < frames; f++) {
      const radius = 104 + f * 16 + 12;
      take.writeFloatLE(take.readFloatLE(radius) * 1.04, radius);
    }
  }
  return take;
}

export function viewerWardrobe(output) {
  const folder = mkdtempSync(join(tmpdir(), 'JQWardrobe-'));
  const executable = join(process.env.UE_ROOT || join(homedir(), 'Epic Games/UE_5.9'), 'Engine/Binaries/Win64/UnrealPak.exe');
  const run = (log, ...args) => {
    const path = join(folder, log + '.log');
    const result = spawnSync(executable, [...args, '-unattended', '-abslog=' + path],
      { cwd: folder, stdio: 'ignore', windowsHide: true, timeout: 240000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'UnrealPak failed. See ' + path);
  };
  const base = join(folder, 'Original'), check = join(folder, 'Check');
  const target = join(folder, 'ArmbarWeb-Wasm.pak');
  run('extract', join(output, pak), '-Extract', base);
  const expected = new Map();
  for (const key of files(base)) expected.set(key, join(base, key));
  const edits = new Map();
  for (const [key, path] of expected) {
    const take = /^ArmbarWeb\/Content\/Playback\/([a-z0-9-]+)\.take$/.exec(key);
    if (take) {
      const data = viewerTake(take[1]);
      assert.ok(readFileSync(path).subarray(0, 104).equals(data.subarray(0, 104)), key);
      writeFileSync(path, data);
      continue;
    }
    if (!key.startsWith(wardrobe)) continue;
    const name = key.slice(wardrobe.length);
    if (/^(face|beard)-shaved-/.test(name)) continue;
    // Use the same split seam as the inline player. Recoloring the
    // shared vertices in the original belt would restore the gradient.
    if (name === 'belt.part') {
      const belt = gunzipSync(readFileSync(new URL('../../../public/assets/study-cast/' + assets.belt, import.meta.url)));
      vertexCount(belt);
      edits.set(name, belt);
    }
    if (name.startsWith('face-')) edits.set(name.replace('face-', 'face-shaved-'), shave(readFileSync(path)));
    // Beard selection in the engine includes the face id in the filename.
    if (name.startsWith('beard-')) edits.set(name.replace('beard-', 'beard-shaved-'), readFileSync(path));
  }
  assert.ok(edits.has('face-shaved-original.part') && edits.has('belt.part'));
  for (const [name, data] of edits) {
    const path = join(folder, name);
    writeFileSync(path, data);
    expected.set(wardrobe + name, path);
  }
  const order = [...expected.keys()].sort();
  const list = join(folder, 'files.txt');
  writeFileSync(list, order.map(key => '"' + expected.get(key) + '" "../../../' + key + '" -compress\n').join(''));
  run('pack', target, '-create=' + list, '-compressionformats=Oodle', '-compresslevel=4', '-compressmethod=Kraken', '-platform=Wasm');
  run('test', target, '-Test');
  run('check', target, '-Extract', check);
  assert.deepEqual(files(check), order);
  for (const [key, path] of expected) assert.ok(readFileSync(path).equals(readFileSync(join(check, key))), key);
  console.log('Verified', order.length, 'viewer files in', folder);

  const before = readFileSync(join(output, pak)), after = readFileSync(target);
  const changes = new Map([[pak, after]]);
  for (const file of ['wasm-cache.json', 'wasm-manifest.json']) {
    const text = readFileSync(join(output, file), 'utf8');
    const rows = JSON.parse(text), entry = rows.find(row => row.url === pak);
    assert.equal(entry.size, before.length);
    assert.equal(entry.sha1, sha1(before));
    entry.size = after.length;
    entry.sha1 = sha1(after);
    const next = text.replace(String(before.length), String(entry.size)).replace(sha1(before), entry.sha1);
    assert.deepEqual(JSON.parse(next), rows);
    changes.set(file, next);
  }
  return changes;
}

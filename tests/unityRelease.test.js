import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { sourceSnapshot, verifySnapshot, validateBundle, pack, restore, verifySite, unityModelPreload } from '../tools/unity_release.mjs';

const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jiuquest-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, value) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), value); };
  put('unity/JiuQuestCombat/Assets/JiuQuest/Runtime.cs', 'class Runtime {}\r\n');
  put('unity/JiuQuestCombat/Packages/manifest.json', '{}\n');
  put('unity/JiuQuestCombat/ProjectSettings/ProjectVersion.txt', '6000.3.28f1\n');
  const moves = Array.from({ length: 16 }, (_, index) => `move_${String.fromCharCode(97 + index)}`);
  for (const move of moves) put(`public/animations/bjj/${move}.glb`, `binary:${move}`);
  put('public/animations/bjj/manifest.json', '{}\n');
  const manifest = { protocolVersion: 1, unityVersion: '6000.3.28f1', streamingAssetsUrl: '/unity/StreamingAssets', supportedMoves: moves,
    loaderUrl: '/unity/Build/abc.loader.js', dataUrl: '/unity/Build/def.data.unityweb', frameworkUrl: '/unity/Build/ghi.framework.js.unityweb', codeUrl: '/unity/Build/jkl.wasm.unityweb' };
  const payload = {
    'Build/abc.loader.js': Buffer.from('window.createUnityInstance = () => {};'),
    'Build/def.data.unityweb': zlib.gzipSync(Buffer.from('data')),
    'Build/ghi.framework.js.unityweb': zlib.gzipSync(Buffer.from('framework')),
    'Build/jkl.wasm.unityweb': zlib.gzipSync(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])),
    'build-manifest.json': Buffer.from(JSON.stringify(manifest)),
    'build-privacy-check.json': Buffer.from(JSON.stringify({ generatedPerformanceMetadataExcluded: true, packedAssetsChecked: 42 })),
    'build-source.json': Buffer.from(JSON.stringify(sourceSnapshot(root))),
  };
  for (const name of [...moves.map((move) => `${move}.glb`), 'manifest.json']) payload[`StreamingAssets/Bjj/${name}`] = fs.readFileSync(path.join(root, 'public/animations/bjj', name));
  for (const [name, bytes] of Object.entries(payload)) put(`public/unity/${name}`, bytes);
  put('public/unity/build-sha256.txt', Object.entries(payload).map(([name, bytes]) => `${hash(bytes)}  ${name}`).join('\n'));
  return { root, put, payload };
}

test('source provenance survives checkout line endings and rejects source changes', (t) => {
  const { root, put } = fixture(t);
  const snapshot = sourceSnapshot(root);
  put('unity/JiuQuestCombat/Assets/JiuQuest/Runtime.cs', 'class Runtime {}\n');
  assert.doesNotThrow(() => verifySnapshot(snapshot, root));
  put('unity/JiuQuestCombat/Assets/JiuQuest/Runtime.cs', 'class DifferentRuntime {}\n');
  assert.throws(() => verifySnapshot(snapshot, root), /changed after/);
});

test('model preload identifies only the installed player boot configuration', (t) => {
  const { root, put } = fixture(t);
  const name = 'public/unity/Build/def.data.unityweb';
  assert.equal(unityModelPreload(root), null);
  const decoy = 'build-guid=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n';
  const buildGuid = '0123456789abcdef0123456789abcdef';
  const config = `gfx-threading-mode=4\r\nbuild-guid=${buildGuid}\r\n`;
  const entries = [['data.unity3d', decoy], ['boot.config', config]];
  const headerEnd = entries.reduce((size, [filename]) => size + 12 + filename.length, 20);
  const header = Buffer.alloc(headerEnd);
  header.write('UnityWebData1.0\0');
  header.writeUInt32LE(headerEnd, 16);
  let at = 20;
  let offset = headerEnd;
  for (const [filename, content] of entries) {
    header.writeUInt32LE(offset, at);
    header.writeUInt32LE(content.length, at + 4);
    header.writeUInt32LE(filename.length, at + 8);
    header.write(filename, at + 12);
    at += 12 + filename.length;
    offset += content.length;
  }
  put(name, zlib.gzipSync(Buffer.concat([header, Buffer.from(decoy + config)])));
  assert.deepEqual(unityModelPreload(root), { dataUrl: '/unity/Build/def.data.unityweb', buildGuid });
  put(name, zlib.gzipSync(Buffer.concat([header, Buffer.from(decoy)])));
  assert.equal(unityModelPreload(root), null);
  fs.unlinkSync(path.join(root, 'public/unity/build-manifest.json'));
  assert.equal(unityModelPreload(root), null);
});

test('release round trip restores exact engine and all separate clips without a Unity license', (t) => {
  const { root, payload, put } = fixture(t);
  const release = pack(root);
  fs.rmSync(path.join(root, 'public/unity'), { recursive: true });
  const result = restore(root);
  assert.equal(result.files, 24);
  assert.equal(result.moves, 16);
  for (const [name, bytes] of Object.entries(payload)) assert.deepEqual(fs.readFileSync(path.join(root, 'public/unity', name)), bytes);
  assert.equal(release.files.length, 7);
  fs.cpSync(path.join(root, 'public/unity'), path.join(root, 'dist/unity'), { recursive: true });
  put('dist/index.html', '<script src="/assets/app.js"></script>');
  put('dist/CNAME', 'jiuquest.com');
  assert.equal(verifySite(path.join(root, 'dist'), root).verifiedFiles, 24);
  put('dist/unity/Build/abc.loader.js', 'wrong');
  assert.throws(() => verifySite(path.join(root, 'dist'), root), /exact approved player/);
});

test('release rejects a corrupted archive before writing output', (t) => {
  const { root, put } = fixture(t);
  pack(root);
  const existing = fs.readFileSync(path.join(root, 'public/unity/build-manifest.json'));
  put('releases/unity/player.bundle.gz', 'corrupt');
  assert.throws(() => restore(root), /archive hash mismatch/);
  assert.deepEqual(fs.readFileSync(path.join(root, 'public/unity/build-manifest.json')), existing);
});

test('only an empty player folder yields new release cleanup candidates', t => {
  const { root, payload } = fixture(t);
  pack(root);
  const output = path.join(root, 'public/unity');
  fs.renameSync(output, path.join(root, 'native-player'));
  fs.mkdirSync(path.join(output, 'StreamingAssets/Bjj'), { recursive: true });
  const createdFiles = [];
  restore(root, { createdFiles });
  assert.equal(createdFiles.length, Object.keys(payload).length);
  for (const item of createdFiles) {
    const stat = fs.lstatSync(path.join(output, item.path), { bigint: true });
    assert.deepEqual(item, {
      path: item.path, sha256: hash(payload[item.path]), size: payload[item.path].length,
      dev: String(stat.dev), ino: String(stat.ino), mtimeNs: String(stat.mtimeNs),
    });
  }
  // Leave a partial player as if cleanup was interrupted.
  const keep = path.join(output, 'Build/abc.loader.js');
  const id = fs.lstatSync(keep, { bigint: true });
  fs.unlinkSync(path.join(output, 'build-manifest.json'));
  for (const attempt of [1, 2]) {
    const receipt = [];
    restore(root, { createdFiles: receipt });
    assert.deepEqual(receipt, [], 'retained player was never ours to delete, attempt ' + attempt);
    assert.equal(fs.lstatSync(keep, { bigint: true }).ino, id.ino);
    assert.equal(fs.lstatSync(keep, { bigint: true }).mtimeNs, id.mtimeNs);
    assert.deepEqual(fs.readFileSync(path.join(output, 'build-manifest.json')), payload['build-manifest.json']);
  }
});

test('restore preserves unexpected files and unpublished edits before the first write', t => {
  const { root, put } = fixture(t);
  pack(root);
  const output = path.join(root, 'public/unity');
  fs.unlinkSync(path.join(output, 'build-sha256.txt'));
  const missing = path.join(output, 'Build/abc.loader.js');
  fs.unlinkSync(missing);
  for (const name of ['private.txt', 'Build/def.data.unityweb']) {
    put('public/unity/' + name, 'unpublished');
    assert.throws(() => restore(root), /Preserved unpublished/);
    assert.equal(fs.existsSync(missing), false);
    assert.equal(fs.readFileSync(path.join(output, name), 'utf8'), 'unpublished');
    fs.unlinkSync(path.join(output, name));
  }
});

test('Unity restore refuses a linked parent, nested junction, or hardlink', t => {
  const { root } = fixture(t);
  pack(root);
  const output = path.join(root, 'public/unity');
  const build = path.join(output, 'Build');
  const detached = path.join(root, 'private');
  fs.renameSync(build, detached);
  fs.symlinkSync(detached, build, 'junction');
  assert.throws(() => restore(root), /Unsafe Unity/);
  fs.unlinkSync(build);
  fs.renameSync(detached, build);
  const asset = path.join(build, 'abc.loader.js');
  fs.linkSync(asset, path.join(root, 'shared'));
  assert.throws(() => restore(root), /Unsafe Unity/);
  assert.equal(fs.lstatSync(asset).nlink, 2);
  fs.renameSync(output, detached);
  fs.symlinkSync(detached, output, 'junction');
  assert.throws(() => restore(root), /Unsafe Unity/);
  assert.equal(fs.lstatSync(asset).nlink, 2);
});

test('release restoration tolerates Git checkout line endings in the clip manifest', (t) => {
  const { root, put } = fixture(t);
  pack(root);
  put('public/animations/bjj/manifest.json', '{}\r\n');
  assert.doesNotThrow(() => restore(root));
  assert.equal(fs.readFileSync(path.join(root, 'public/unity/StreamingAssets/Bjj/manifest.json'), 'utf8'), '{}\n');
});

test('release rejects updated choreography and stale staged copies', (t) => {
  const { root, put } = fixture(t);
  pack(root);
  put('public/animations/bjj/move_a.glb', 'changed');
  assert.throws(() => restore(root), /changed after/);
  assert.throws(() => pack(root), /changed after/);
});

test('bundle allowlist blocks traversal even when content hashes are internally consistent', (t) => {
  const { root } = fixture(t);
  pack(root);
  const bundle = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root, 'releases/unity/player.bundle.gz'))));
  bundle.files.push({ path: '../../escape.txt', bytes: 4, sha256: hash('evil'), content: Buffer.from('evil').toString('base64') });
  assert.throws(() => validateBundle(bundle), /Unexpected file/);
});

test('pack refuses a player without privacy verification', (t) => {
  const { root, put, payload } = fixture(t);
  payload['build-privacy-check.json'] = Buffer.from('{"generatedPerformanceMetadataExcluded":false}');
  put('public/unity/build-privacy-check.json', payload['build-privacy-check.json']);
  put('public/unity/build-sha256.txt', Object.entries(payload).map(([name, bytes]) => `${hash(bytes)}  ${name}`).join('\n'));
  assert.throws(() => pack(root), /privacy verification/);
});

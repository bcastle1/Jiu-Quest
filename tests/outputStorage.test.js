import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareOutputDirectory, viteOutputStorage, runStorageHelper, storagePython, publishPositionLayers } from '../tools/output_storage.mjs';

test('position rebuilds keep old layers, unrelated drafts and avoid identical rewrites', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'jq-layers-'));
  t.after(() => fs.rmSync(repo, { recursive:true, force:true }));
  const asset = path.join(repo, 'base.webp'), draft = path.join(repo, 'sketch.webp');
  fs.writeFileSync(asset, 'private');
  fs.writeFileSync(draft, 'draft');
  const layers = new Map([[asset, Buffer.from('rendered')]]);
  publishPositionLayers(repo, layers);
  const [job] = fs.readdirSync(path.join(repo, 'tmp'));
  assert.equal(fs.readFileSync(path.join(repo, 'tmp', job, 'previous-0-base.webp'), 'utf8'), 'private');
  assert.equal(fs.readFileSync(draft, 'utf8'), 'draft');
  assert.equal(fs.readFileSync(asset, 'utf8'), 'rendered');
  publishPositionLayers(repo, layers);
  assert.deepEqual(fs.readdirSync(path.join(repo, 'tmp')), [job]);
});

test('Vite prepares only dist and dedicated tmp builds in this checkout', () => {
  const repo = path.join(os.tmpdir(), 'JiuQuest fixture');
  const calls = [];
  const plugin = viteOutputStorage(repo, dir => calls.push(dir));
  assert.equal(plugin.apply, 'build');
  const run = (outDir, root = repo, write = true) => plugin.configResolved({ root, build: { outDir, write } });
  run('dist');
  run(path.join(repo, 'tmp', 'site preview'));
  run('dist/dev');
  for (const dir of ['.', 'tmp', 'tmp/../src', 'dist/../../dist', 'dist-copy', '../tmp/site', 'public', 'tools']) run(dir);
  run('dist', path.join(repo, 'nested'));
  run('dist', repo, false);
  assert.deepEqual(calls, ['dist', 'tmp/site preview', 'dist/dev'].map(dir => path.join(repo, dir)));
});

test('Windows uses only the system shell and passes the directory as one literal argument', t => {
  t.mock.property(process, 'platform', 'win32');
  t.mock.property(process, 'env', { ...process.env, SystemRoot: 'C:\\Windows', SystemDrive: 'C:' });
  const launch = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  for (const dir of ['dist', '\\\\server\\share\\site', 'C:\\', 'C:\\dir\\..', 'C:\\dir:stream']) {
    assert.equal(prepareOutputDirectory(dir), false);
  }
  const output = 'C:\\JiuQuest\\tmp\\preview & build 1';
  process.env.SystemRoot = 'D:\\Windows';
  assert.equal(prepareOutputDirectory(output), false);
  process.env.SystemRoot = 'C:\\other';
  assert.equal(prepareOutputDirectory(output), false);
  process.env.SystemRoot = 'C:\\Windows';
  assert.equal(prepareOutputDirectory(output), true);
  assert.equal(launch.mock.callCount(), 1);
  const [shell, args, options] = launch.mock.calls[0].arguments;
  assert.equal(shell, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(args, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File',
    fileURLToPath(new URL('../tools/prepare_output_storage.ps1', import.meta.url)), '-Mode', 'Output', '-Directory', output]);
  assert.equal(options.windowsHide, true);
  assert.equal(options.stdio, 'pipe');
  assert.ok(options.timeout > 0);
  assert.ok(!options.shell);
});

test('no shell runs on other platforms and failed compression never blocks a build', t => {
  const launch = t.mock.method(childProcess, 'spawnSync', () => ({ status: 1 }));
  const warning = t.mock.method(console, 'warn', () => {});
  const output = 'C:\\JiuQuest\\dist';
  const platform = t.mock.property(process, 'platform', 'linux');
  t.mock.property(process, 'env', { ...process.env, SystemRoot: 'C:\\Windows', SystemDrive: 'C:' });
  assert.equal(prepareOutputDirectory(output), false);
  assert.equal(launch.mock.callCount(), 0);
  platform.mock.restore();
  t.mock.property(process, 'platform', 'win32');
  assert.equal(prepareOutputDirectory(output), false);
  launch.mock.mockImplementation(() => ({ status: 0, stdout: 'WARNING: Skipped' }));
  assert.equal(prepareOutputDirectory(output), false);
  launch.mock.mockImplementation(() => { throw new Error('Unavailable'); });
  assert.equal(prepareOutputDirectory(output), false);
  assert.equal(warning.mock.callCount(), 3);
});

function storageFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jq-vite-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (outDir = 'dist') => {
    const plugin = viteOutputStorage(root, () => {});
    const build = { write: true, outDir };
    plugin.configResolved({ root, build });
    assert.equal(build.emptyOutDir, false);
    return plugin;
  };
  return { root, run };
}

test('Vite will not empty a populated preview or follow a junction', t => {
  const { root, run } = storageFixture(t);
  const target = path.join(root, 'tmp/preview');
  fs.mkdirSync(target, { recursive: true });
  const draft = path.join(target, 'draft');
  fs.writeFileSync(draft, 'kept');
  assert.throws(() => run('tmp/preview'), /empty build directory/);
  fs.symlinkSync(target, path.join(root, 'dist'), 'junction');
  assert.throws(() => run(), /Unsafe build directory/);
  assert.equal(fs.readFileSync(draft, 'utf8'), 'kept');
});

test('Windows preserves an earlier site and skips cleanup on failed or incomplete builds', { skip: process.platform !== 'win32' }, t => {
  const { root, run } = storageFixture(t);
  const launch = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  t.mock.method(console, 'warn', () => {});
  for (const reason of ['incomplete', 'build', 'render', 'close']) {
    fs.mkdirSync(path.join(root, 'dist'));
    fs.writeFileSync(path.join(root, 'dist', 'draft'), reason);
    const plugin = run();
    if (reason !== 'incomplete') plugin.writeBundle.handler();
    if (reason === 'build') plugin.buildEnd(new Error('failed'));
    if (reason === 'render') plugin.renderError(new Error('failed'));
    plugin.closeBundle(reason === 'close' ? new Error('failed') : undefined);
  }
  assert.equal(launch.mock.callCount(), 0);
  const keeps = fs.readdirSync(path.join(root, 'tmp'));
  assert.equal(keeps.length, 4);
  assert.deepEqual(keeps.map(folder => fs.readFileSync(path.join(root, 'tmp', folder, 'dist/draft'), 'utf8')).sort(),
    ['build', 'close', 'incomplete', 'render']);
});

test('a successful local build offers just its previous site to cleanup once', { skip: process.platform !== 'win32' }, t => {
  if (!storagePython()) return t.skip('Python unavailable');
  const { root, run } = storageFixture(t);
  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root, 'dist/draft'), 'mine');
  const launch = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }));
  t.mock.method(console, 'warn', () => {});
  const plugin = run();
  plugin.writeBundle.handler();
  assert.equal(launch.mock.callCount(), 0);
  plugin.closeBundle();
  plugin.closeBundle();
  assert.equal(launch.mock.callCount(), 1);
  const [, args, options] = launch.mock.calls[0].arguments;
  assert.deepEqual(args.slice(-2), [fileURLToPath(new URL('../tools/cleanup_web.py', import.meta.url)), 'previous']);
  const { backup } = JSON.parse(options.input);
  assert.match(backup, /^tmp\/previous-vite-[a-zA-Z0-9]{6}\/dist$/);
  assert.equal(fs.readFileSync(path.join(root, backup, 'draft'), 'utf8'), 'mine');
});

test('Windows runs only a known repo helper via isolated Python with piped input', { skip: process.platform !== 'win32' }, t => {
  const python = storagePython();
  if (!python) return t.skip('Python unavailable');
  const launch = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0, stdout: 'done', stderr: '' }));
  const script = fileURLToPath(new URL('../unreal/ArmbarWeb/Tools/render_storage.py', import.meta.url));
  assert.equal(runStorageHelper('relative.py', [], ''), null);
  assert.equal(runStorageHelper(fileURLToPath(new URL('./unityRelease.test.js', import.meta.url)), [], ''), null);
  assert.equal(launch.mock.callCount(), 0);
  assert.deepEqual(runStorageHelper(script, ['previous'], '{"files":[]}'), { status: 0, stdout: 'done', stderr: '' });
  const [executable, args, options] = launch.mock.calls[0].arguments;
  assert.equal(executable, python);
  assert.deepEqual(args, ['-I', '-B', script, 'previous']);
  assert.equal(options.windowsHide, true);
  assert.equal(options.input, '{"files":[]}');
  assert.ok(!options.shell);
});

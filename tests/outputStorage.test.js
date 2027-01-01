import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareOutputDirectory, viteOutputStorage } from '../tools/output_storage.mjs';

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

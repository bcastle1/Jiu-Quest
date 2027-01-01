import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createShavedFrames, encodeShavedFilm } from '../unreal/ArmbarWeb/Tools/shaved_capture.mjs';

function scratch(t) {
  const temp = mkdtempDisposableSync(join(os.tmpdir(), 'JQ shaved capture '));
  t.after(() => temp.remove());
  return join(temp.path, 'ArmbarWeb');
}

function mockWindows(t, command) {
  t.mock.method(os, 'platform', () => 'win32');
  for (const [key, value] of Object.entries({ SystemRoot: 'C:\\Windows', SystemDrive: 'C:' })) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  return t.mock.method(childProcess, 'execFileSync', command);
}

test('marks only the new empty Films directory and refuses an existing capture', t => {
  const project = scratch(t);
  const compact = mockWindows(t, () => {});
  const raw = createShavedFrames(project);
  assert.equal(raw, join(project, 'Local', 'Films'));
  const [exe, args, options] = compact.mock.calls[0].arguments;
  assert.equal(exe, 'C:\\Windows\\System32\\compact.exe');
  assert.deepEqual(args, ['/C', '/Q', 'Films']);
  assert.equal(options.cwd, join(project, 'Local'));
  assert.equal(options.windowsHide, true);
  assert.ok(!options.shell);
  assert.deepEqual(readdirSync(raw), []);
  const draft = join(raw, 'draft.bgra');
  writeFileSync(draft, 'private');
  assert.throws(() => createShavedFrames(project), { code: 'EEXIST' });
  assert.equal(compact.mock.callCount(), 1);
  assert.equal(readFileSync(draft, 'utf8'), 'private');
});

test('compression errors and unsafe Windows paths leave a usable capture folder', t => {
  const compact = mockWindows(t, () => { throw Error('Unsupported volume'); });
  const warn = t.mock.method(console, 'warn', () => {});
  const raw = createShavedFrames(scratch(t));
  writeFileSync(join(raw, 'work.bgra'), 'uncompressed');
  process.env.SystemRoot = '..\\custom';
  assert.deepEqual(readdirSync(createShavedFrames(scratch(t))), []);
  assert.equal(compact.mock.callCount(), 1);
  assert.equal(warn.mock.callCount(), 2);
});

test('verified, failed, and conflicting encodes all retain the raw capture', async t => {
  t.mock.method(os, 'platform', () => 'linux');
  const project = scratch(t);
  const raw = createShavedFrames(project);
  const videos = join(project, 'videos');
  mkdirSync(videos);
  const src = join(raw, 'sweep-fighter.bgra');
  const movie = join(videos, 'sweep-fighter.mkv');
  writeFileSync(src, 'unpublished frames');
  const run = async (command, args) => {
    if (command === 'ffmpeg') {
      assert.ok(args.includes('-n'));
      assert.equal(args[args.indexOf('-i') + 1], src);
      writeFileSync(args.at(-1), 'verified', { flag: 'wx' });
    } else {
      assert.equal(command, 'ffprobe');
      return JSON.stringify({ streams: [{ width: 1280, height: 720, r_frame_rate: '24/1', nb_read_frames: '2' }] });
    }
  };
  await assert.rejects(encodeShavedFilm(async () => { throw Error('encode failed'); }, src, videos, 2), /encode failed/);
  await encodeShavedFilm(run, src, videos, 2);
  assert.equal(readFileSync(movie, 'utf8'), 'verified');
  writeFileSync(movie, 'private edit');
  await assert.rejects(encodeShavedFilm(run, src, videos, 2), /existing movie/);
  assert.equal(readFileSync(movie, 'utf8'), 'private edit');
  assert.equal(readFileSync(src, 'utf8'), 'unpublished frames');
});

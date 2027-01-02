import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./prepare_output_storage.ps1', import.meta.url));
const tools = path.dirname(helper);

function regularFile(file) {
  try {
    return fs.lstatSync(file).isFile() && !path.relative(file, fs.realpathSync.native(file));
  } catch { return false; }
}

// Resolve installed interpreters explicitly. Never use a binary from the build directory or PATH.
export function storagePython() {
  if (process.platform !== 'win32') return null;
  const home = os.homedir();
  return [
    path.join(home, '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'),
    path.join(home, 'Epic Games/UE_5.9/Engine/Binaries/ThirdParty/Python3/3.13/Win64/python.exe'),
    ...['314', '313', '312', '311'].map(version => path.join(home, 'AppData/Local/Programs/Python', 'Python' + version, 'python.exe')),
  ].find(regularFile) ?? null;
}

export function runStorageHelper(scriptAbsolutePath, argsArray, inputString) {
  const python = storagePython();
  if (!python || !path.isAbsolute(scriptAbsolutePath) || !regularFile(scriptAbsolutePath)) return null;
  const relative = path.relative(path.dirname(tools), scriptAbsolutePath).split(path.sep).join('/');
  if (!/^(?:tools|unreal\/ArmbarWeb\/Tools)\/[a-z_]+\.py$/.test(relative)) return null;
  try {
    const result = childProcess.spawnSync(python, ['-I', '-B', scriptAbsolutePath, ...argsArray], {
      windowsHide: true, stdio: 'pipe', input: inputString, encoding: 'utf8', timeout: 180_000,
    });
    if (!result.error) return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } catch {
    // Keep successful builds usable when optional reclaim tooling is unavailable.
  }
  return null;
}

export function cleanWebCopies(args, receipt) {
  if (process.platform !== 'win32') return;
  const result = runStorageHelper(path.join(tools, 'cleanup_web.py'), args, JSON.stringify(receipt));
  if (result?.stdout) console.log(result.stdout.trim());
  if (result?.status !== 0) console.warn('JiuQuest cleanup incomplete. Unverified copies were retained.');
}

// Set directory inheritance before the build writes files. A machine without
// NTFS compression must still be able to produce the same build.
export function prepareOutputDirectory(absoluteDirectory) {
  const root = process.env.SystemRoot;
  if (process.platform !== 'win32' || !/^[a-z]:\\Windows$/i.test(root) ||
      root.slice(0, 2).toLowerCase() !== process.env.SystemDrive?.toLowerCase() ||
      !/^[a-z]:[\\/]/i.test(absoluteDirectory) || /[:\0]/.test(absoluteDirectory.slice(2))) return false;
  const directory = path.win32.resolve(absoluteDirectory);
  if (directory === path.win32.parse(directory).root) return false;
  const shell = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const result = childProcess.spawnSync(shell, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
      '-File', helper, '-Mode', 'Output', '-Directory', directory,
    ], { windowsHide: true, stdio: 'pipe', encoding: 'utf8', timeout: 30_000 });
    // The helper is silent on success. A PowerShell warning can still exit zero.
    if (!result.error && result.status === 0 && !result.stdout?.trim() && !result.stderr?.trim()) return true;
  } catch {
    // A blocked shell or unavailable helper should only affect space usage.
  }
  console.warn('JiuQuest could not prepare output compression. Continuing with normal storage.');
  return false;
}

export function ensureOutputDir(dir) {
  if (path.dirname(dir) !== dir) ensureOutputDir(path.dirname(dir));
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir);
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('Unsafe output directory: ' + dir);
}

// Keep both versions through publication. Undo moves in reverse order without
// replacing a path that appeared during rollback.
export function publishStaged(entries) {
  const undo = [];
  const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
  function move(from, to) {
    if (exists(to)) throw new Error('Occupied output: ' + to);
    fs.renameSync(from, to);
    undo.push([to, from]);
  }
  try {
    for (const { file, previous, fresh } of entries) {
      if (exists(file)) move(file, previous);
      move(fresh, file);
    }
  } catch (error) {
    for (const [from, to] of undo.reverse()) {
      try { if (!exists(to)) fs.renameSync(from, to); }
      catch { console.warn('Retained output at ' + from); }
    }
    throw error;
  }
}

// A position can share its output directory with hand-edited layers. Keep any
// differing versions for review and skip writing identical files altogether.
export function publishPositionLayers(repo, outputs) {
  const changed = [];
  for (const [file, bytes] of outputs) {
    ensureOutputDir(path.dirname(file));
    const old = fs.lstatSync(file, { throwIfNoEntry: false });
    if (old && (!old.isFile() || old.nlink !== 1)) throw new Error('Unsafe layer: ' + file);
    if (!old || !fs.readFileSync(file).equals(bytes)) changed.push({ file, bytes });
  }
  if (!changed.length) return;
  ensureOutputDir(path.join(repo, 'tmp'));
  const stage = fs.mkdtempSync(path.join(repo, 'tmp', 'position-layers-'));
  console.warn('Position layer staging and prior versions: ' + stage);
  for (const [i, item] of changed.entries()) {
    item.name = i + '-' + path.basename(item.file);
    item.fresh = path.join(stage, item.name);
    item.previous = path.join(stage, 'previous-' + item.name);
    fs.writeFileSync(item.fresh, item.bytes, { flag: 'wx' });
  }
  publishStaged(changed);
}

function populated(root, output) {
  let entry = root;
  for (const part of path.relative(root, output).split(path.sep)) {
    entry = path.join(entry, part);
    const info = fs.lstatSync(entry, { throwIfNoEntry: false });
    if (!info) return false;
    if (!info.isDirectory()) throw new Error('Unsafe build directory: ' + entry);
  }
  return fs.readdirSync(output).length > 0;
}

export function preserveViteOutput(repo, output = path.join(repo, 'dist')) {
  if (!populated(repo, output)) return null;
  if (path.relative(path.join(repo, 'dist'), output) || process.platform !== 'win32') {
    throw new Error('Choose an empty build directory. Existing output preserved at ' + output);
  }
  const tmp = path.join(repo, 'tmp');
  if (!fs.lstatSync(tmp, { throwIfNoEntry: false })) fs.mkdirSync(tmp);
  if (!fs.lstatSync(tmp).isDirectory()) throw new Error('Unsafe build backup directory: ' + tmp);
  const backup = path.join(fs.mkdtempSync(path.join(tmp, 'previous-vite-')), 'dist');
  fs.renameSync(output, backup);
  console.warn('Previous Vite output preserved at ' + backup);
  return { backup: path.relative(repo, backup).split(path.sep).join('/') };
}

export function viteOutputStorage(repo, prepare = prepareOutputDirectory) {
  let previous, written = false, failed = false;
  return {
    name: 'jiuquest-output-storage',
    apply: 'build',
    configResolved({ root, build }) {
      if (!build.write || path.relative(repo, root)) return;
      const output = path.resolve(root, build.outDir);
      const [parent, child] = path.relative(repo, output).split(path.sep);
      if (parent !== 'dist' && !(parent === 'tmp' && child)) return;
      // Never let Vite recursively empty a folder that might contain private work.
      build.emptyOutDir = false;
      previous = preserveViteOutput(repo, output);
      prepare(output);
    },
    buildEnd(error) { if (error) failed = true; },
    renderError() { failed = true; },
    writeBundle: { order: 'post', sequential: true, handler() { written = true; } },
    closeBundle(error) {
      if (previous && written && !failed && !error) cleanWebCopies(['previous'], previous);
      previous = null;
    },
  };
}

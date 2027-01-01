import childProcess from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./prepare_output_storage.ps1', import.meta.url));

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

export function viteOutputStorage(repo, prepare = prepareOutputDirectory) {
  return {
    name: 'jiuquest-output-storage',
    apply: 'build',
    configResolved({ root, build }) {
      if (!build.write || path.relative(repo, root)) return;
      const output = path.resolve(root, build.outDir);
      const [parent, child] = path.relative(repo, output).split(path.sep);
      if (parent === 'dist' || (parent === 'tmp' && child)) prepare(output);
    },
  };
}

import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { lstatSync, mkdirSync, renameSync } from 'node:fs';
import os from 'node:os';
import { basename, join, resolve, win32 } from 'node:path';

export function createShavedFrames(project) {
  assert.ok(resolve(project) === project && basename(project) === 'ArmbarWeb', 'Invalid capture project');
  const local = join(project, 'Local');
  const raw = join(local, 'Films');
  // Exclusive creation keeps an existing capture or junction out of this run.
  for (const directory of [project, local, raw]) mkdirSync(directory);
  if (os.platform() === 'win32') {
    try {
      const root = process.env.SystemRoot;
      if (!/^[a-z]:\\Windows$/i.test(root) || root.slice(0, 2).toLowerCase() !== process.env.SystemDrive?.toLowerCase()) {
        throw Error('Unexpected Windows system path');
      }
      // Only mark the empty directory. New files inherit transparent NTFS compression.
      childProcess.execFileSync(win32.join(root, 'System32', 'compact.exe'), ['/C', '/Q', 'Films'],
        { cwd: local, windowsHide: true, stdio: 'pipe', timeout: 15000 });
    } catch (error) {
      console.warn('Could not enable NTFS compression. Keeping all captures uncompressed.', error.message);
    }
  }
  return raw;
}

export async function encodeShavedFilm(run, src, videos, frames) {
  const name = basename(src, '.bgra');
  assert.match(name, /^[a-z0-9-]+-(fighter|opponent)$/);
  const temp = join(videos, name + '.partial.mkv');
  const movie = join(videos, name + '.mkv');
  await run('ffmpeg', ['-nostdin', '-loglevel', 'error', '-n', '-f', 'rawvideo', '-pix_fmt', 'bgra',
    '-video_size', '1280x720', '-framerate', '24', '-i', src, '-an', '-frames:v', String(frames),
    '-c:v', 'libx264rgb', '-threads', '4', '-pix_fmt', 'bgr0', '-preset', 'ultrafast', '-crf', '0', temp]);
  const info = JSON.parse(await run('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,r_frame_rate,nb_read_frames', '-of', 'json', temp])).streams[0];
  assert.deepEqual([info.width, info.height, info.r_frame_rate, +info.nb_read_frames], [1280, 720, '24/1', frames]);
  assert.ok(!lstatSync(movie, { throwIfNoEntry: false }), 'Refusing to replace an existing movie');
  renameSync(temp, movie);
  // A valid private MKV does not establish that the final layers reached GitHub.
}

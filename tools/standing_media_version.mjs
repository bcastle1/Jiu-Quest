import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { STANDING_MEDIA_DIRECTORIES } from '../src/unreal/standingMedia.js';

// Include the actual shipped pixels and movies, even when a stable logical URL is reused.
export function standingMediaVersion(publicDir) {
  const digest = createHash('sha256');
  function addDirectory(relative) {
    const entries = readdirSync(join(publicDir, relative), { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const name = relative + entry.name;
      if (entry.isDirectory()) {
        addDirectory(name + '/');
      } else if (entry.isFile() && /\.(?:webp|mp4|png|json)$/.test(name)) {
        digest.update(name).update('\0');
        digest.update(createHash('sha256').update(readFileSync(join(publicDir, name))).digest());
      }
    }
  }
  for (const directory of STANDING_MEDIA_DIRECTORIES) addDirectory(directory.slice(1));
  return digest.digest('hex').slice(0, 16);
}

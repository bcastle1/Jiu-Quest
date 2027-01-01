import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { profileAsset } from '../src/unreal/profileMedia.js';
import { readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { allMoves } from '../src/data/curriculum.js';
import { REPO, restore, verifySite } from './unity_release.mjs';
import { cleanWebCopies, preserveViteOutput } from './output_storage.mjs';

const files = [];
restore(REPO, { createdFiles: files });
// Use the actual checkout, including a scoped Pages-Source release.
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
const pages = process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REPOSITORY === 'bcastle1/Jiu-Quest'
  && process.env.GITHUB_REF === 'refs/heads/main';
const previous = preserveViteOutput(REPO);
const build = spawnSync(process.execPath, [path.join(REPO, 'node_modules/vite/bin/vite.js'), 'build'], {
  cwd: REPO, env: { ...process.env, VITE_COMBAT_ENGINE: 'unity', VITE_JQ_BUILD: revision, VITE_JQ_PROFILE_SOURCE: pages ? revision : '' }, stdio: 'inherit',
});
if (build.status !== 0) process.exit(build.status || 1);
// Publish the exact IDs beside the build that enables them. The settings API
// consults this list when an admin edits a move added after its last deploy.
writeFileSync(path.join(REPO, 'dist/move-ids.json'), JSON.stringify(allMoves.map(move => move.id)) + '\n');
console.log(JSON.stringify(verifySite(path.join(REPO, 'dist')), null, 2));

// Omit only generated copies that the production bundle reads from GitHub.
// Keep the tracked originals in public and the complete offline PR artifact.
if (pages) {
  const orbit = path.join(REPO, 'dist/assets/profile-orbit');
  for (const file of readdirSync(orbit, { recursive: true })) {
    const name = file.split(path.sep).join('/');
    if (name.endsWith('.webp') && profileAsset(name, revision).startsWith('https://')) {
      unlinkSync(path.join(orbit, file));
    }
  }
}

// No cleanup if Vite failed or the finished site did not match the verified release.
if (previous) cleanWebCopies(['previous'], previous);
if (files.length) cleanWebCopies([], { files });

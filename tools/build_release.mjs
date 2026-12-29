import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { allMoves } from '../src/data/curriculum.js';
import { REPO, restore, verifySite } from './unity_release.mjs';

restore();
// Use the actual checkout, including a scoped Pages-Source release.
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
const build = spawnSync(process.execPath, [path.join(REPO, 'node_modules/vite/bin/vite.js'), 'build'], {
  cwd: REPO, env: { ...process.env, VITE_COMBAT_ENGINE: 'unity', VITE_JQ_BUILD: revision }, stdio: 'inherit',
});
if (build.status !== 0) process.exit(build.status || 1);
// Publish the exact IDs beside the build that enables them. The settings API
// consults this list when an admin edits a move added after its last deploy.
writeFileSync(path.join(REPO, 'dist/move-ids.json'), JSON.stringify(allMoves.map(move => move.id)) + '\n');
console.log(JSON.stringify(verifySite(path.join(REPO, 'dist')), null, 2));

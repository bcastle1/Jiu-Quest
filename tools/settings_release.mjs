// Package the settings and account APIs without any game assets or secrets.
import { readFileSync } from 'node:fs';
import { allMoves } from '../src/data/curriculum.js';
import { moveSurfaces } from '../src/moveAvailability.js';

const catalog = Object.fromEntries(allMoves.map(move => [move.id, moveSurfaces]));
const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const files = ['package.json', 'api/move-availability.js', 'api/players.js', 'players.js', 'playerMail.js'].map(file => ({
  file, data: source('settings-service/' + file),
}));
files.push({ file: 'arenaModes.js', data: source('src/arenaModes.js') });
files.push({ file: 'handler.js', data: source('settings-service/handler.js').replace('../src/arenaModes.js', './arenaModes.js') });
files.push({ file: 'catalog.js', data: 'export default ' + JSON.stringify(catalog) + ';\n' });
// Explicit one-time release job. Regular deployments don't run migrations or
// need a database driver. The build fails closed before the API is published.
if (process.argv.includes('--player-lifecycle')) {
  const pkg = JSON.parse(files[0].data);
  pkg.devDependencies = { postgres: '3.4.8' };
  files[0].data = JSON.stringify(pkg);
  files.push({ file: 'lifecycle.sql', data: source('supabase/migrations/202612240002_player_lifecycle.sql') });
  files.push({ file: 'upgrade.mjs', data: source('tools/player_lifecycle_release.mjs') });
  files.push({ file: 'vercel.json', data: JSON.stringify({ buildCommand: 'node upgrade.mjs', outputDirectory: 'public' }) });
  files.push({ file: 'public/index.html', data: '<title>JiuQuest Settings</title>' });
}
console.log(JSON.stringify(files));

// Print the exact files for a standalone JiuQuest Settings deployment.
// The endpoint only needs the supported switches and timers, never the game assets.
import { readFileSync } from 'node:fs';
import { availabilityCatalog, moveSurfaces } from '../src/moveAvailability.js';

const catalog = Object.fromEntries(availabilityCatalog.map(move => [move.id, move.study ? ['training'] : moveSurfaces]));
const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const files = ['package.json', 'api/move-availability.js'].map(file => ({
  file, data: source('settings-service/' + file),
}));
files.push({ file: 'arenaModes.js', data: source('src/arenaModes.js') });
files.push({ file: 'handler.js', data: source('settings-service/handler.js').replace('../src/arenaModes.js', './arenaModes.js') });
files.push({ file: 'catalog.js', data: 'export default ' + JSON.stringify(catalog) + ';\n' });
console.log(JSON.stringify(files));

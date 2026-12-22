// Print the exact files for a standalone JiuQuest Settings deployment.
// The endpoint only needs the supported switches, never the game assets.
import { readFileSync } from 'node:fs';
import { availabilityCatalog, moveSurfaces } from '../src/moveAvailability.js';

const catalog = Object.fromEntries(availabilityCatalog.map(move => [move.id, move.study ? ['training'] : moveSurfaces]));
const files = ['package.json', 'api/move-availability.js', 'handler.js'].map(file => ({
  file, data: readFileSync(new URL('../settings-service/' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n'),
}));
files.push({ file: 'catalog.js', data: 'export default ' + JSON.stringify(catalog) + ';\n' });
console.log(JSON.stringify(files));

import { publishedMoveIds, settingsHandler } from '../handler.js';
import { readSettings, writeSettings } from '../settingsStore.js';
import catalog from '../catalog.js';

export default settingsHandler({ read: readSettings, write: writeSettings, catalog, loadMoveIds: publishedMoveIds });

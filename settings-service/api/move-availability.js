import { publishedMoveIds, settingsHandler } from '../handler.js';
import { readSettings, writeSettings } from '../settingsStore.js';
import { settingsBroadcast } from '../settingsBroadcast.js';
import catalog from '../catalog.js';

const { notify } = settingsBroadcast();
export default settingsHandler({ read: readSettings, write: writeSettings, notify, catalog, loadMoveIds: publishedMoveIds });

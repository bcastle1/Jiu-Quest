import { settingsBroadcast } from '../settingsBroadcast.js';
import { settingsEvents } from '../settingsEvents.js';

const { subscribe } = settingsBroadcast();
export default { fetch: settingsEvents(subscribe) };

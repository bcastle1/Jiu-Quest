// Run in the settings deployment build. Test a disposable topic so players
// see no test notices. This check never reads or writes game settings.
import { randomUUID } from 'node:crypto';
import { settingsBroadcast } from './settingsBroadcast.js';

const topic = 'jq-test-' + randomUUID();
const listener = settingsBroadcast({ topic });
const sender = settingsBroadcast({ topic });
let unsubscribe;
let timeout;
try {
  await new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('Realtime delivery timed out')), 15000);
    unsubscribe = listener.subscribe({
      async ready() {
        if (!await sender.notify({ version: 7, rivalVersion: 3 })) reject(new Error('Realtime publish failed'));
      },
      change(hint) {
        if (hint.version === 7 && hint.rivalVersion === 3) resolve();
      },
      close() { reject(new Error('Realtime subscription unavailable')); },
    });
  });
  console.log('Verified delivery of settings revisions on an isolated topic.');
} finally {
  clearTimeout(timeout);
  unsubscribe?.();
}

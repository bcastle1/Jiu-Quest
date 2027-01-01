// One-off provisioning for a verified player. Use a dedicated JiuQuest project.
// Supply secrets to this process through the vault, never command arguments.
import { pathToFileURL } from 'node:url';
import { passwordError } from '../src/playerPassword.js';

export async function createPlayer(email, env, request = fetch) {
  const url = env.SUPABASE_URL?.replace(/\/$/, '');
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  const password = env.JIUQUEST_TEMPORARY_PASSWORD;
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !key || passwordError(password) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Check provisioning settings.');
  const post = async (path, value) => {
    const response = await request(url + path, {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { apikey: key, 'Content-Type': 'application/json', ...(key.startsWith('eyJ') && { Authorization: 'Bearer ' + key }) },
      body: JSON.stringify(value),
    });
    if (!response.ok) throw new Error('Provisioning failed. Check the player directory before retrying.');
    return response.json();
  };
  const directory = () => post('/rest/v1/rpc/jq_player', { action: 'admin-list', payload: { page: 1, search: email } });
  const before = await directory();
  if (before.total !== 0) throw new Error('Matching account already exists. No password changed.');
  const user = await post('/auth/v1/admin/users', {
    email, password, email_confirm: true, app_metadata: { must_change_password: true },
  });
  const after = await directory();
  if (!user.id || !user.app_metadata?.must_change_password || !after.players?.some(p => p.id === user.id && p.confirmed && p.email === email)) {
    throw new Error('Player creation could not be verified. Check the directory.');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await createPlayer((process.argv[2] || '').trim().toLowerCase(), process.env);
    console.log('Created and verified the player. Password change required on first login.');
  } catch {
    console.error('Account not verified. Check the project, vault configuration and existing registrations.');
    process.exitCode = 1;
  }
}

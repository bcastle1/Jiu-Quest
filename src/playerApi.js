const live = ['jiuquest.com', 'www.jiuquest.com'].includes(window.location.hostname);
const endpoint = live ? 'https://jiuquest-settings.vercel.app/api/players'
  : import.meta.env.VITE_PLAYER_ACCOUNTS === 'true' ? '/api/players' : null;
export const canUseAccounts = Boolean(endpoint);

export async function accountRequest(action, body = {}, token) {
  const unavailable = 'Player accounts are unavailable. Please try again shortly.';
  if (!endpoint) throw new Error(unavailable);
  let response;
  const payload = JSON.stringify({ ...body, action });
  // Finish the last action even if the user closes this tab. Larger
  // rosters must use an ordinary request above the fetch keepalive limit.
  const keepSave = action === 'save' && new TextEncoder().encode(payload).length < 60 * 1024;
  try {
    response = await fetch(endpoint, {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
      ...((keepSave || action === 'play-event' || (action === 'presence' && body.mode === 'leave')) && { keepalive: true }),
      referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(25000),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: payload,
    });
  } catch {
    throw new Error(unavailable);
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const fallback = response.status === 413 ? 'This roster is too large to save.' : unavailable;
    throw Object.assign(new Error(result?.message || fallback), { status: response.status });
  }
  return result;
}

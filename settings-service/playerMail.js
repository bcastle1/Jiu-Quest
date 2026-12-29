import { usernamePattern } from '../src/playerUsername.js';

// Only server configuration chooses the sender. Only Auth creates link tokens.
const messages = {
  signup: ['Confirm your JiuQuest email', 'Finish registration',
    'Confirm your username and set a password. Your first fighter will use your username.'],
  invite: ['You’re invited to JiuQuest', 'Accept invitation',
    'A JiuQuest admin invited you to join. Choose a password, then log in with this email address.'],
  reset: ['Reset your JiuQuest password', 'Reset password',
    'Choose a new password for your JiuQuest account. This will sign you out on other devices.'],
};

export function hasPlayerMailer(env) {
  return Boolean(env.RESEND_API_KEY?.trim() &&
    /^[a-z0-9._+-]+@(?:[a-z0-9-]+\.)*jiuquest\.com$/i.test(env.PLAYER_EMAIL_FROM));
}

export async function sendPlayerMail(env, request, to, kind, link, username) {
  if (!hasPlayerMailer(env) || env.PLAYER_EMAIL_PAUSED === 'true' ||
      !/^https:\/\/jiuquest\.com\/#(signup|invite|reset)=[a-z0-9_.-]+$/i.test(link)) throw new Error('mail');
  if (kind === 'signup') {
    if (typeof username !== 'string' || !usernamePattern.test(username)) throw new Error('mail');
    link += '&username=' + encodeURIComponent(username);
  }
  const htmlLink = link.replaceAll('&', '&amp;');
  const [subject, label, detail] = messages[kind];
  const note = 'This private link expires and can be used once. If you weren’t expecting this email, you can ignore it.';
  const text = [subject, detail, label, link, note, 'JiuQuest · jiuquest.com'].join('\n\n');
  const html = `<div style="max-width:520px;margin:auto;background:#101923;padding:28px;border-radius:12px;color:#edf2f7;font:16px/1.55 Arial,sans-serif">
    <div style="font-weight:bold;font-style:italic;color:#f4cb7d;letter-spacing:2px">JIUQUEST</div>
    <h1 style="font-size:24px;line-height:1.2">${subject}</h1><p>${detail}</p>
    <p style="margin:28px 0"><a href="${htmlLink}" style="background:#f4cb7d;color:#111820;padding:14px 20px;font-weight:bold;text-decoration:none;border-radius:6px">${label}</a></p>
    <p style="color:#b9c5d0;font-size:14px">${note}</p>
    <p style="color:#b9c5d0;font-size:13px">If the button doesn’t work, copy this link into your browser.</p>
    <a href="${htmlLink}" style="color:#f4cb7d;font-size:13px;word-break:break-all">${htmlLink}</a></div>`;
  return deliver(env, request, to, subject, text, html);
}

export async function sendAddressCode(env, request, to, code) {
  if (!hasPlayerMailer(env) || env.PLAYER_EMAIL_PAUSED === 'true' || !/^[0-9]{8}$/.test(code)) throw new Error('mail');
  const subject = 'Confirm your new JiuQuest email';
  const intro = 'Enter this code in the JiuQuest account window where you requested the change.';
  const note = 'This code expires in 10 minutes. Never share it. If you did not request this change, ignore this message.';
  const text = [intro, code, note, 'JiuQuest · jiuquest.com'].join('\n\n');
  const html = `<div style="max-width:520px;margin:auto;background:#101923;padding:28px;color:#edf2f7;font:16px/1.55 Arial,sans-serif">
    <h1 style="font-size:24px">${subject}</h1><p>${intro}</p>
    <p style="font-size:30px;letter-spacing:4px;color:#f4cb7d">${code}</p><p>${note}</p></div>`;
  return deliver(env, request, to, subject, text, html);
}

async function deliver(env, request, to, subject, text, html) {
  try {
    const response = await request('https://api.resend.com/emails', {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'JiuQuest <' + env.PLAYER_EMAIL_FROM + '>', to: [to], subject, text, html }),
    });
    if (!response.ok || !(await response.json()).id) throw new Error('mail');
  } catch {
    // The provider's error body may contain recipient or delivery details.
    throw new Error('mail');
  }
}

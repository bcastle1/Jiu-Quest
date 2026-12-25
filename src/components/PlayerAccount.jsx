import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloudAlert, KeyRound, LogIn, LogOut, UserRoundCheck, UserRoundPlus } from 'lucide-react';
import './PlayerAccount.css';

const registrationIntro = 'Save your fighters, training progress and match records across devices.';
const screens = {
  login: ['Log in', 'Log in', 'Pick up your roster and training progress on any device.'],
  emailRegister: ['Create account', 'Send confirmation link', registrationIntro],
  register: ['Create account', 'Create account', registrationIntro],
  signup: ['Finish registration', 'Set password', 'Choose a password, then log in with the email address you registered.'],
  forgot: ['Forgot password?', 'Send reset link', 'Enter your account email to request a password reset link.'],
  reset: ['Choose a password', 'Reset password'],
  invite: ['Accept invitation', 'Set password', 'Choose a password, then log in with the email address your admin invited.'],
  change: ['Change password', 'Update password'],
  account: ['Player account'],
};

export default function PlayerAccount({ account, Modal }) {
  const trigger = useRef(null);
  const [host, setHost] = useState(null);
  const [view, setView] = useState(null);
  const [identifier, setIdentifier] = useState('');
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const { user, recovery, syncError } = account;
  const forced = user?.mustChangePassword;
  const page = account.invitation ? 'invite' : account.signup ? 'signup' : recovery ? 'reset' : forced ? 'change' : view;
  const [title, action, intro] = screens[page] ?? [];
  const pending = sending || account.busy;
  const canEmail = account.emailDelivery && !account.emailPaused;
  const registrationPage = canEmail ? 'emailRegister' : 'register';
  const registering = page === 'emailRegister' || page === 'register';
  const needsEmail = page === 'emailRegister' || page === 'forgot';
  const identityLabel = needsEmail ? 'Email' : page === 'register' ? 'Username' : 'Username or email';
  const linkPassword = ['signup', 'reset', 'invite'].includes(page);
  const newPassword = page === 'register' || page === 'change' || linkPassword;
  const playerName = user?.username || user?.email;
  const Icon = syncError ? CloudAlert : user ? UserRoundCheck : LogIn;

  // Keep the dialog outside the header's stacking context, inside the game theme.
  useEffect(() => setHost(trigger.current.closest('.app-shell')), []);

  function show(next, notice = '') {
    setView(next);
    setMessage(notice);
    setError('');
    if (!next || (next === 'register' && identifier.includes('@')) ||
        ((next === 'forgot' || next === 'emailRegister') && !identifier.includes('@'))) setIdentifier('');
  }

  function openDialog(event, next) {
    event.currentTarget.focus({ preventScroll: true });
    show(next);
  }

  async function run(task) {
    if (pending) return;
    setError('');
    setMessage('');
    setSending(true);
    try {
      await task();
    } catch (err) {
      setError(err.message || 'Please try again.');
    } finally {
      setSending(false);
    }
  }

  const logout = () => run(async () => {
    await account.logout();
    show(null);
  });

  function close() {
    if (sending) return;
    if (linkPassword) account.cancelRecovery();
    else if (forced) return logout();
    show(null);
  }

  function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const address = identifier.trim();
    const password = data.get('password') ?? '';
    run(async () => {
      if (newPassword) {
        if (Array.from(password).length < 10) throw new Error('Use at least 10 characters.');
        if (new TextEncoder().encode(password).length > 72) throw new Error('Use 72 bytes or fewer. Some characters take more than one byte.');
        if (password !== data.get('confirm')) throw new Error('The new passwords don’t match.');
      }
      if (page === 'login') {
        await account.login(address, password);
        show(null);
      } else if (registering) {
        if (page === 'register' && address.includes('@')) throw new Error('Enter a username without an email address.');
        const result = await account.register(address, password);
        if (result?.message) show('login', result.message);
        else show(null);
      } else if (page === 'forgot') {
        const result = await account.requestReset(address);
        show('login', result?.message || 'If the account exists, check your email for a reset link.');
      } else if (linkPassword) {
        const result = await account.resetPassword(password);
        show('login', result?.message || 'Password reset. Log in with your new password.');
      } else if (page === 'change') {
        const result = await account.changePassword(data.get('current'), password);
        if (result?.message) {
          setIdentifier(playerName);
          show('login', result.message);
        } else show('account', 'Password updated.');
      }
    });
  }

  return <>
    <div className="player-account-actions">
      <button type="button" ref={trigger} className="player-account-trigger" aria-haspopup="dialog"
        aria-label={user ? 'Account' : 'Login'} data-state={syncError ? 'error' : user ? 'signed-in' : 'guest'}
        title={syncError || (user ? playerName : 'Log in')}
        onClick={event => openDialog(event, user ? 'account' : 'login')}>
        <Icon size={20} aria-hidden="true" />
        <span>{user ? 'Account' : 'Log in'}</span>
      </button>
      {!user && <button type="button" className="player-account-trigger" aria-haspopup="dialog"
        aria-label="Create account" data-state="register" title="Create account"
        onClick={event => openDialog(event, registrationPage)}>
        <UserRoundPlus size={20} aria-hidden="true" />
        <span>Create<span className="account-label-detail"> account</span></span>
      </button>}
    </div>
    {host && page && createPortal(
      <Modal title={title} onClose={close}>
        <form className="gate-form player-account" key={page} onSubmit={submit} aria-busy={!!pending}>
          {intro && <p>{intro}</p>}
          {forced && page === 'change' && <p>Replace your temporary password to continue.</p>}
          {message && <p className="account-notice" role="status">{message}</p>}
          {page === 'account' && user && <>
            <p className="account-address">{playerName}</p>
            {syncError ? <>
              <p className="form-error" role="alert">{syncError}</p>
              <button type="button" className="primary-button" disabled={pending} onClick={() => run(() => account.retry())}>Retry sync</button>
            </> : <p role="status">{account.status}</p>}
            <button autoFocus type="button" className="secondary-button" disabled={pending} onClick={() => show('change')}>
              <KeyRound size={17} /> Change password
            </button>
          </>}
          {registering && canEmail && <div className="segmented" role="group" aria-label="Register with">
            {['emailRegister', 'register'].map(method => <button key={method} type="button" disabled={pending}
              aria-pressed={page === method} className={page === method ? 'active' : ''}
              onClick={() => show(method)}>{method === 'emailRegister' ? 'Email' : 'Username'}</button>)}
          </div>}
          {(page === 'login' || registering || page === 'forgot') && <label>{identityLabel}
            <input autoFocus required type={needsEmail ? 'email' : 'text'} name="username"
              autoComplete="username" autoCapitalize="none" spellCheck={false}
              aria-describedby={registering ? 'account-name-hint' : undefined}
              maxLength={page === 'register' ? 24 : 254}
              value={identifier} onChange={event => setIdentifier(event.target.value)} />
          </label>}
          {registering && <small id="account-name-hint">
            {needsEmail ? 'We’ll email you a link to confirm your address and set your password.' :
              'Use 3–24 letters, numbers, underscores or hyphens. Start with a letter or number. Save your password. Username accounts have no email reset.'}
          </small>}
          {page === 'change' && <label>Current password
            <input autoFocus type="password" name="current" autoComplete="current-password" required />
          </label>}
          {(newPassword || page === 'login') && <label>
            {page === 'change' || linkPassword ? 'New password' : 'Password'}
            <input autoFocus={linkPassword} required name="password" type="password"
              autoComplete={newPassword ? 'new-password' : 'current-password'} minLength={newPassword ? 10 : undefined}
              aria-describedby={newPassword ? 'account-password-hint' : undefined} />
          </label>}
          {newPassword && <>
            <small id="account-password-hint">Use at least 10 characters.</small>
            <label>Confirm password
              <input required type="password" name="confirm" autoComplete="new-password" />
            </label>
          </>}
          {error && <p className="form-error" role="alert">{error}</p>}
          {action && <button type="submit" className="primary-button" disabled={pending}>
            {page === 'login' && <LogIn size={18} />}
            {pending ? 'Please wait…' : action}
          </button>}
          {page === 'login' && <div className="account-links">
            <button type="button" disabled={pending} onClick={() => show(registrationPage)}>Create account</button>
            {!account.emailPaused && <button type="button" disabled={pending} onClick={() => show('forgot')}>Forgot password?</button>}
          </div>}
          {(page === 'forgot' || registering) &&
            <button type="button" className="account-link" disabled={pending} onClick={() => show('login')}>Back to login</button>}
          {page === 'change' && !forced &&
            <button type="button" className="account-link" disabled={pending} onClick={() => show('account')}>Back to account</button>}
          {(page === 'account' || (forced && page === 'change')) &&
            <button type="button" className="account-link" disabled={pending} onClick={logout}><LogOut size={17} /> Log out</button>}
        </form>
      </Modal>, host)}
  </>;
}

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleUserRound, CloudAlert, KeyRound, LogIn, LogOut, UserRoundCheck } from 'lucide-react';
import './PlayerAccount.css';

const screens = {
  login: ['Log in', 'Log in', 'Pick up your roster and training progress on any device.'],
  register: ['Create account', 'Create account', 'Save your fighters, training progress and match records across devices.'],
  forgot: ['Forgot password?', 'Send reset link', 'Enter your account email to request a password reset link.'],
  reset: ['Choose a password', 'Reset password'],
  change: ['Change password', 'Update password'],
  account: ['Player account'],
};

export default function PlayerAccount({ account, Modal }) {
  const trigger = useRef(null);
  const [host, setHost] = useState(null);
  const [view, setView] = useState(null);
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const { user, recovery, syncError } = account;
  const forced = user?.mustChangePassword;
  const page = recovery ? 'reset' : forced ? 'change' : view;
  const [title, action, intro] = screens[page] ?? [];
  const pending = sending || account.busy;
  const needsEmail = ['login', 'register', 'forgot'].includes(page);
  const newPassword = ['register', 'reset', 'change'].includes(page);
  const Icon = syncError ? CloudAlert : user ? UserRoundCheck : CircleUserRound;

  // Keep the dialog outside the header's stacking context, inside the game theme.
  useEffect(() => setHost(trigger.current.closest('.app-shell')), []);

  function show(next, notice = '') {
    setView(next);
    setMessage(notice);
    setError('');
    if (!next) setEmail('');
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
    if (recovery) account.cancelRecovery();
    else if (forced) return logout();
    show(null);
  }

  function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const address = email.trim();
    const password = data.get('password');
    run(async () => {
      if (newPassword) {
        if (Array.from(password).length < 10) throw new Error('Use at least 10 characters.');
        if (new TextEncoder().encode(password).length > 72) throw new Error('Use 72 bytes or fewer. Some characters take more than one byte.');
        if (password !== data.get('confirm')) throw new Error('The new passwords don’t match.');
      }
      if (page === 'login') {
        await account.login(address, password);
        show(null);
      } else if (page === 'register') {
        const result = await account.register(address, password);
        if (result?.message) show('login', result.message);
        else show(null);
      } else if (page === 'forgot') {
        const result = await account.requestReset(address);
        show('login', result?.message || 'If the account exists, check your email for a reset link.');
      } else if (page === 'reset') {
        const result = await account.resetPassword(password);
        show('login', result?.message || 'Password reset. Log in with your new password.');
      } else if (page === 'change') {
        const result = await account.changePassword(data.get('current'), password);
        if (result?.message) {
          setEmail(user.email);
          show('login', result.message);
        } else show('account', 'Password updated.');
      }
    });
  }

  return <>
    <button type="button" ref={trigger} className="player-account-trigger" aria-haspopup="dialog"
      aria-label={user ? 'Account' : 'Login'} data-state={syncError ? 'error' : user ? 'signed-in' : 'guest'}
      title={syncError || (user ? user.email : 'Log in or create an account')}
      onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        show(user ? 'account' : 'login');
      }}>
      <Icon size={20} aria-hidden="true" />
      <span>{user ? 'Account' : 'Log in'}</span>
    </button>
    {host && page && createPortal(
      <Modal title={title} onClose={close}>
        <form className="gate-form player-account" key={page} onSubmit={submit} aria-busy={!!pending}>
          {intro && <p>{intro}</p>}
          {forced && page === 'change' && <p>Replace your temporary password to continue.</p>}
          {message && <p className="account-notice" role="status">{message}</p>}
          {page === 'account' && user && <>
            <p className="account-address">{user.email}</p>
            {syncError ? <>
              <p className="form-error" role="alert">{syncError}</p>
              <button type="button" className="primary-button" disabled={pending} onClick={() => run(() => account.retry())}>Retry sync</button>
            </> : <p role="status">{account.status}</p>}
            <button autoFocus type="button" className="secondary-button" disabled={pending} onClick={() => show('change')}>
              <KeyRound size={17} /> Change password
            </button>
          </>}
          {needsEmail && <label>Email
            <input autoFocus required type="email" name="email" autoComplete="username" autoCapitalize="none"
              maxLength={254} value={email} onChange={event => setEmail(event.target.value)} />
          </label>}
          {page === 'change' && <label>Current password
            <input autoFocus type="password" name="current" autoComplete="current-password" required />
          </label>}
          {(newPassword || page === 'login') && <label>
            {page === 'change' || page === 'reset' ? 'New password' : 'Password'}
            <input autoFocus={page === 'reset'} required name="password" type="password"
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
            <button type="button" disabled={pending} onClick={() => show('register')}>Create account</button>
            <button type="button" disabled={pending} onClick={() => show('forgot')}>Forgot password?</button>
          </div>}
          {(page === 'forgot' || page === 'register') &&
            <button type="button" className="account-link" disabled={pending} onClick={() => show('login')}>Back to login</button>}
          {page === 'change' && !forced &&
            <button type="button" className="account-link" disabled={pending} onClick={() => show('account')}>Back to account</button>}
          {(page === 'account' || (forced && page === 'change')) &&
            <button type="button" className="account-link" disabled={pending} onClick={logout}><LogOut size={17} /> Log out</button>}
        </form>
      </Modal>, host)}
  </>;
}

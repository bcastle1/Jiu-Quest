import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloudAlert, KeyRound, LogIn, LogOut, Mail, Trash2, UserRoundCheck, UserRoundPlus } from 'lucide-react';
import { usernameHint, usernamePattern } from '../playerUsername.js';
import { leaderboardSize } from '../leaderboardWeights.js';
import './PlayerAccount.css';

const registrationIntro = 'Save your fighters, training progress and match records across devices.';
const joinedDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'long' });
const screens = {
  login: ['Log in', 'Log in', 'Pick up your roster and training progress on any device.'],
  emailRegister: ['Create account', 'Send confirmation link', registrationIntro],
  register: ['Create account', 'Create account', registrationIntro],
  signup: ['Finish registration', 'Set password', 'Confirm your username and choose a password. You can log in with your username or email.'],
  forgot: ['Forgot password?', 'Send reset link', 'Enter your account email to request a password reset link.'],
  reset: ['Choose a password', 'Reset password'],
  invite: ['Accept invitation', 'Set password', 'Choose a password, then log in with the email address your admin invited.'],
  change: ['Change password', 'Update password'],
  account: ['Player account'],
  profile: ['Username & leaderboard', 'Save changes'],
  rename: ['Change fighter name and username', 'Save changes'],
  emailStart: ['Account email', 'Send confirmation code'],
  emailConfirm: ['Verify your email', 'Confirm email'],
  deleteWarning: ['Delete account'],
  deleteAccount: ['Confirm deletion', 'Permanently delete account'],
};

export default function PlayerAccount({ account, Modal, fighterRename, clearRename }) {
  const trigger = useRef(null);
  const [host, setHost] = useState(null);
  const [view, setView] = useState(null);
  const [identifier, setIdentifier] = useState('');
  const [nameVisibility, setNameVisibility] = useState(null);
  const nameInput = useRef(null);
  const [visibility, setVisibility] = useState('username');
  const [pendingEmail, setPendingEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const { user, recovery, syncError } = account;
  const forced = user?.mustChangePassword;
  const page = account.invitation ? 'invite' : account.signup ? 'signup' : recovery ? 'reset' : forced ? 'change'
    : fighterRename ? 'rename' : view;
  const naming = page === 'login' && Boolean(nameVisibility);
  const [title, action, intro] = naming ? ['Choose a username', 'Save and log in'] : screens[page] ?? [];
  const pending = sending || account.busy;
  const canEmail = account.emailDelivery && !account.emailPaused;
  const registrationPage = canEmail ? 'emailRegister' : 'register';
  const registering = page === 'emailRegister' || page === 'register';
  const emailSignup = page === 'emailRegister' || page === 'signup' || naming;
  const needsEmail = page === 'emailRegister' || page === 'forgot';
  const identityLabel = needsEmail ? 'Email' : page === 'register' ? 'Username' : 'Username or email';
  const linkPassword = ['signup', 'reset', 'invite'].includes(page);
  const newPassword = page === 'register' || page === 'change' || linkPassword;
  const playerName = user?.username || user?.email;
  const joined = Date.parse(user?.createdAt);
  const renaming = page === 'rename';
  const changingName = renaming || (page === 'profile' && identifier.trim() !== (user?.username ?? ''));
  const sharing = renaming ? user.visibility : visibility;
  const showEmail = sharing === 'email' && Boolean(user?.email);
  const Icon = syncError ? CloudAlert : user ? UserRoundCheck : LogIn;

  // Keep the dialog outside the header's stacking context, inside the game theme.
  useEffect(() => setHost(trigger.current.closest('.app-shell')), []);
  useEffect(() => {
    if (naming && !pending) nameInput.current?.focus();
  }, [naming, pending]);

  function show(next, notice = '') {
    setNameVisibility(null);
    setView(next);
    setMessage(notice);
    setError('');
    if (next === 'profile') {
      setIdentifier(user.username ?? '');
      setVisibility(user.visibility ?? 'username');
    }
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
    if (renaming) clearRename();
    show(null);
  }

  function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const address = renaming ? fighterRename : identifier.trim();
    const signupName = emailSignup ? data.get(page === 'login' ? 'signupUsername' : 'username').trim() : undefined;
    const password = data.get('password') ?? '';
    run(async () => {
      if (emailSignup && !usernamePattern.test(signupName)) throw new Error(usernameHint);
      if (newPassword) {
        if (Array.from(password).length < 10) throw new Error('Use at least 10 characters.');
        if (new TextEncoder().encode(password).length > 72) throw new Error('Use 72 bytes or fewer. Some characters take more than one byte.');
        if (password !== data.get('confirm')) throw new Error('The new passwords don’t match.');
      }
      if (page === 'login') {
        const result = await account.login(address, password, signupName);
        if (result?.needsUsername) {
          setNameVisibility(result.visibility ?? 'username');
          return setMessage(result.message);
        }
        show(null);
      } else if (registering) {
        if (page === 'register' && address.includes('@')) throw new Error('Enter a username without an email address.');
        if (page === 'register' && !usernamePattern.test(address)) throw new Error(usernameHint);
        const result = await account.register(address, password, signupName);
        if (result?.message) show('login', result.message);
        else show(null);
      } else if (page === 'forgot') {
        const result = await account.requestReset(address);
        show('login', result?.message || 'If the account exists, check your email for a reset link.');
      } else if (page === 'profile' || renaming) {
        if ((address || user.username || sharing === 'username') && !usernamePattern.test(address)) {
          throw new Error(usernameHint);
        }
        const result = await account.updateProfile({
          username: address, visibility: sharing, confirmEmail: data.has('confirmEmail'),
          ...(showEmail && { displayEmail: user.email }),
          ...(changingName && { currentPassword: data.get('current') }),
        });
        if (renaming) {
          clearRename();
          if (!result?.pending) return show(null);
        }
        show('account', result?.pending
          ? 'Account updated. Your fighter changes still need to sync. Choose Retry sync below.'
          : 'Account updated.');
      } else if (page === 'emailStart') {
        const email = data.get('email').trim();
        if (email.toLowerCase() === user.email?.toLowerCase()) throw new Error('Enter a different email address.');
        const result = await account.startEmail(email, data.get('current'));
        setPendingEmail(email);
        show('emailConfirm', result.message);
      } else if (page === 'emailConfirm') {
        const code = data.get('code').trim();
        if (!/^[0-9]{8}$/.test(code)) throw new Error('Enter the 8-digit code from your email.');
        await account.confirmEmail(code);
        setPendingEmail('');
        show('account', 'Email updated.');
      } else if (page === 'deleteAccount') {
        await account.deleteAccount(data.get('current'), data.get('confirm'));
        show(null);
      } else if (linkPassword) {
        const result = await account.resetPassword(password, signupName);
        if (page === 'signup') setIdentifier(result.needsUsername ? '' : result.username ?? signupName);
        show('login', result?.message || 'Password reset. Log in with your new password.');
        if (result.needsUsername) setNameVisibility('username');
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
            {user.username && user.email && <p>{user.email}</p>}
            {Number.isFinite(joined) && <p>Joined <time dateTime={user.createdAt}>{joinedDate.format(joined)}</time></p>}
            {syncError ? <>
              <p className="form-error" role="alert">{syncError}</p>
              <button type="button" className="primary-button" disabled={pending} onClick={() => run(() => account.retry())}>Retry sync</button>
            </> : <p role="status">{account.status}</p>}
            <button autoFocus type="button" className="secondary-button" disabled={pending} onClick={() => show('profile')}>
              <UserRoundCheck size={17} /> Username &amp; leaderboard
            </button>
            <button type="button" className="secondary-button" disabled={pending || !canEmail}
              onClick={() => show(pendingEmail ? 'emailConfirm' : 'emailStart')}>
              <Mail size={17} /> {user.email ? 'Change email' : 'Add email'}
            </button>
            {!canEmail && <small>Email changes are temporarily unavailable.</small>}
            <button type="button" className="secondary-button" disabled={pending} onClick={() => show('change')}>
              <KeyRound size={17} /> Change password
            </button>
          </>}
          {page === 'emailStart' && user && <>
            <p>After confirmation, use the new address for login and password resets. Other devices will be logged out. Your email stays off the leaderboard unless you choose to show it.</p>
            <label>New email address
              <input autoFocus required type="email" name="email" autoComplete="email" autoCapitalize="none"
                spellCheck={false} maxLength={254} defaultValue={pendingEmail} disabled={pending} />
            </label>
            <label>Current password
              <input required type="password" name="current" autoComplete="current-password" disabled={pending} />
            </label>
          </>}
          {page === 'emailConfirm' && <>
            <p>Check <strong>{pendingEmail}</strong> for your confirmation code.</p>
            <label>8-digit confirmation code
              <input autoFocus required type="text" inputMode="numeric" name="code" autoComplete="one-time-code"
                maxLength={8} disabled={pending} />
            </label>
          </>}
          {(page === 'deleteWarning' || page === 'deleteAccount') &&
            <p id="account-delete-warning" className="account-delete-warning">
              This will permanently delete the account for <strong>{playerName}</strong> and all its fighters, training progress, match history and leaderboard points. <strong>This cannot be undone.</strong>
            </p>}
          {page === 'deleteWarning' && <>
            <p id="account-delete-question">Are you sure you want to delete your account?</p>
            <button autoFocus type="button" className="primary-button" disabled={pending}
              aria-describedby="account-delete-warning account-delete-question" onClick={() => show('account')}>
              No, keep my account
            </button>
            <button type="button" className="secondary-button account-delete" disabled={pending}
              onClick={() => show('deleteAccount')}>Yes, continue</button>
          </>}
          {page === 'deleteAccount' && <>
            <label>Current password
              <input autoFocus required type="password" name="current" autoComplete="current-password" disabled={pending} />
            </label>
            <label>Type DELETE to confirm
              <input required type="text" name="confirm" autoComplete="off" autoCapitalize="characters" spellCheck={false} disabled={pending} />
            </label>
          </>}
          {renaming && <>
            <p>Your fighter name and sign-in username will both be <strong><bdi>{fighterRename}</bdi></strong>.</p>
            <p>{sharing === 'username' ? 'This name will appear on the leaderboard.'
              : 'Your username will stay hidden on the public leaderboard.'}</p>
            <label>Current password
              <input autoFocus type="password" name="current" autoComplete="current-password" required disabled={pending} />
            </label>
          </>}
          {page === 'profile' && user && <>
            <label>Username
              <input autoFocus type="text" name="username" autoComplete="username" autoCapitalize="none"
                spellCheck={false} maxLength={24} required={Boolean(user.username) || visibility === 'username'}
                aria-describedby="account-name-hint" disabled={pending} value={identifier}
                onChange={event => setIdentifier(event.target.value)} />
            </label>
            <small id="account-name-hint">
              {!user.username && visibility !== 'username' && 'A username is optional. '}
              {usernameHint} Changing your username also renames your active fighter and updates your login.
              {user.email && ' You can still log in with your email.'}</small>
            {changingName && <label>Current password
              <input type="password" name="current" autoComplete="current-password" required disabled={pending} />
            </label>}
            <label>Show on the public leaderboard
              <select name="visibility" value={visibility} disabled={pending} onChange={event => setVisibility(event.target.value)}>
                <option value="username">Fighter and username</option>
                <option value="hidden">Fighter only</option>
                {user.email && <option value="email">Fighter and email address</option>}
              </select>
            </label>
            <small>Shared usernames appear in the top {leaderboardSize}. If you hide your username, a fighter renamed through Account keeps a separate public name. Your fighter’s rank, stats, score and techniques remain public.</small>
            {showEmail && <>
              <p className="account-public-warning">Anyone visiting JiuQuest will see {user.email} alongside each of your fighters in the top 10.</p>
              {user.visibility !== 'email' && <label className="account-public-confirm">
                <input key={user.email} type="checkbox" name="confirmEmail" required disabled={pending} />
                I agree to show my email address publicly.
              </label>}
            </>}
          </>}
          {registering && canEmail && <div className="segmented" role="group" aria-label="Register with">
            {['emailRegister', 'register'].map(method => <button key={method} type="button" disabled={pending}
              aria-pressed={page === method} className={page === method ? 'active' : ''}
              onClick={() => show(method)}>{method === 'emailRegister' ? 'Email' : 'Username'}</button>)}
          </div>}
          {(page === 'login' || registering || page === 'forgot') && <label>{identityLabel}
            <input autoFocus required type={needsEmail ? 'email' : 'text'} name={page === 'emailRegister' ? 'email' : 'username'}
              autoComplete={needsEmail ? 'email' : 'username'} autoCapitalize="none" spellCheck={false}
              aria-describedby={page === 'register' ? 'account-name-hint' : undefined}
              maxLength={page === 'register' ? 24 : 254}
              value={identifier} onChange={event => setIdentifier(event.target.value)} />
          </label>}
          {page === 'emailRegister' && <small>We’ll email you a link to confirm your address and set your password.</small>}
          {emailSignup && <label>{naming ? 'New username' : 'Username'}
            <input ref={nameInput} required type="text" name={naming ? 'signupUsername' : 'username'}
              autoComplete={naming ? 'off' : 'username'} autoCapitalize="none"
              spellCheck={false} maxLength={24} aria-describedby="account-name-hint"
              defaultValue={page === 'signup' ? account.signupUsername : ''} disabled={pending} />
          </label>}
          {(registering || emailSignup) && <small id="account-name-hint">
            {usernameHint} {naming ? 'Your active fighter will use this name. Your other fighters and training progress stay the same.' :
              'Your first fighter starts with this name.'} You can change it anytime in Profile or Account.
          </small>}
          {naming && <small>{nameVisibility === 'username'
            ? 'Your username will appear on the leaderboard. You can hide it in Account.'
            : 'Your username stays private. Your current leaderboard settings will stay the same.'}</small>}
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
          {(registering || page === 'invite') && <p>
            Play history can include match and training activity, time and approximate region for 365 days. Use Privacy in the game to turn it off.{' '}
            Each fighter ranks separately. The public top {leaderboardSize} shows each fighter’s name, full character, rank, stats, score and learned and mastered techniques.
            {page === 'register' ? ' Your username is public by default. In Account, you can hide it or add an email for password resets.' :
              page === 'emailRegister' ? ' Your username is public by default. You can hide it in Account. Your email stays private unless you choose to share it.' :
              ' If you add a username, it appears by default. You can hide it in Account. Your email stays private unless you choose to share it.'}
          </p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          {action && <button type="submit" className={page === 'deleteAccount' ? 'secondary-button account-delete' : 'primary-button'} disabled={pending}>
            {page === 'login' && <LogIn size={18} />}
            {pending ? 'Please wait…' : action}
          </button>}
          {renaming && <button type="button" className="account-link" disabled={pending} onClick={close}>Cancel</button>}
          {page === 'login' && <div className="account-links">
            <button type="button" disabled={pending} onClick={() => show(registrationPage)}>Create account</button>
            {!account.emailPaused && <button type="button" disabled={pending} onClick={() => show('forgot')}>Forgot password?</button>}
          </div>}
          {(page === 'forgot' || registering) &&
            <button type="button" className="account-link" disabled={pending} onClick={() => show('login')}>Back to login</button>}
          {page === 'emailConfirm' &&
            <button type="button" className="account-link" disabled={pending} onClick={() => show('emailStart')}>Request another code or change address</button>}
          {['change', 'profile', 'emailStart', 'emailConfirm', 'deleteAccount'].includes(page) && !forced &&
            <button type="button" className="account-link" disabled={pending} onClick={() => show('account')}>Back to account</button>}
          {(page === 'account' || (forced && page === 'change')) &&
            <button type="button" className="account-link" disabled={pending} onClick={logout}><LogOut size={17} /> Log out</button>}
          {page === 'account' && <button type="button" className="account-link account-delete" disabled={pending}
            onClick={() => show('deleteWarning')}><Trash2 size={17} /> Delete account</button>}
        </form>
      </Modal>, host)}
  </>;
}

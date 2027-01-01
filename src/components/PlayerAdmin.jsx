import { useEffect, useState } from 'react';
import { Archive, ArchiveRestore, ChevronDown, ChevronUp, Copy, Link2, Mail, RefreshCw, Trash2, Unlock, UserPlus } from 'lucide-react';
import { accountRequest } from '../playerApi.js';
import { usernameHint, usernamePattern } from '../playerUsername.js';
import PlayActivity, { ActivityTime } from './PlayActivity.jsx';
import './PlayerAdmin.css';

const pageSize = 25;
const playerName = player => player.username || player.email;

export default function PlayerAdmin({ token, onExpired }) {
  if (!token || token === 'local') return null;
  return <AccountPanel key={token} token={token} onExpired={onExpired} />;
}

function AccountPanel({ token, onExpired }) {
  const [open, setOpen] = useState(false);
  const [expired, setExpired] = useState(false);
  const [history, setHistory] = useState(null);
  const [revision, setRevision] = useState(0);
  // Hide the directory at the end of the signed Admin session, even if idle.
  useEffect(() => {
    const expires = Number(/^(\d{13})\./.exec(token)?.[1]);
    if (!expires) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [token]);
  useEffect(() => { if (expired) onExpired?.(); }, [expired, onExpired]);

  return (<>
    <section className="panel player-admin" aria-labelledby="player-admin-title">
      <div className="player-admin-bar">
        <div>
          <h2 id="player-admin-title">Player accounts</h2>
          {expired ? <p role="alert">Your session expired. Reopen Admin to sign in.</p>
            : <p>Add or invite players, manage access and set the login attempt limit.</p>}
        </div>
        {!expired && (
          <button type="button" className="secondary-button" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <>Hide accounts <ChevronUp size={17} /></> : <>Manage accounts <ChevronDown size={17} /></>}
          </button>
        )}
      </div>
      {open && !expired && <Directory token={token} expire={() => setExpired(true)}
        showHistory={player => setHistory({ id: player.id, name: playerName(player) })}
        refreshHistory={deletedId => {
          if (deletedId) setHistory(current => current?.id === deletedId ? null : current);
          setRevision(value => value + 1);
        }} />}
    </section>
    {!expired && <PlayActivity token={token} expire={() => setExpired(true)}
      history={history} setHistory={setHistory} revision={revision} />}
  </>);
}

function CreatePlayer({ action, run, busy, cancel, emailDelivery }) {
  const invite = action === 'admin-invite';
  const canSend = invite && emailDelivery;
  const field = invite ? 'email' : 'username';
  return (
    <form className="player-admin-editor" onSubmit={event => {
      event.preventDefault();
      if (busy) return;
      const body = { [field]: new FormData(event.currentTarget).get(field).trim() };
      if (canSend && event.nativeEvent.submitter?.value === 'send') body.send = true;
      run(action, body);
    }}>
      <label>{invite ? 'Email' : 'Username'}
        <input autoFocus required name={field} type={invite ? 'email' : 'text'} autoComplete="off"
          autoCapitalize="none" spellCheck={false} disabled={busy} aria-describedby="player-admin-hint"
          maxLength={invite ? 254 : 24} pattern={invite ? undefined : usernamePattern.source} />
      </label>
      <p id="player-admin-hint">{canSend
        ? 'Send a single-use invitation by email or create a private link to share yourself. Creating a link sends no email.'
        : invite ? 'You’ll get a private link to share with this player. No email will be sent.'
        : usernameHint + ' The player must change the temporary password at first login.'}</p>
      <div className="player-admin-bar">
        {canSend && <button type="submit" className="primary-button" value="send" disabled={busy}>
          <Mail size={16} /> Send invitation
        </button>}
        <button type="submit" className={canSend ? 'secondary-button' : 'primary-button'} disabled={busy}>
          {invite ? 'Create invite link' : 'Create account'}
        </button>
        <button type="button" className="secondary-button" disabled={busy} onClick={cancel}>Cancel</button>
      </div>
    </form>
  );
}

function PrivateResult({ result, dismiss }) {
  const [visible, setVisible] = useState(false);
  const [copied, setCopied] = useState(null);
  const invite = Boolean(result.inviteUrl);
  const value = invite ? result.inviteUrl : result.temporaryPassword;
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setVisible(true);
      setCopied(false);
    }
  }
  return (
    <div className="player-admin-editor">
      <p role="status">{invite ? 'Invite link ready for ' : 'Account created for '}<strong>{playerName(result)}</strong>.</p>
      <p>{invite ? 'Share this expiring, single-use link privately. No email was sent.' : 'Share this temporary password privately.'} Copy it now. It will disappear from this panel in two minutes.</p>
      <label>{invite ? 'Invitation link' : 'Temporary password'}
        <input autoFocus type={visible ? 'text' : 'password'} readOnly value={value} autoComplete="off"
          spellCheck={false} onFocus={event => event.target.select()} />
      </label>
      <div className="player-admin-bar">
        <button type="button" className="primary-button" onClick={copy}><Copy size={16} /> {copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className="secondary-button" onClick={() => setVisible(!visible)}>{visible ? 'Hide' : 'Show'}</button>
        <button type="button" className="secondary-button" onClick={dismiss}>Done</button>
      </div>
      {copied === false && <p role="alert">Select the text and copy it manually.</p>}
    </div>
  );
}

function DeletePlayer({ player, run, busy, cancel }) {
  const [confirm, setConfirm] = useState('');
  const name = playerName(player);
  return (
    <form className="player-admin-editor" onSubmit={event => {
      event.preventDefault();
      if (confirm === name) run('admin-delete', { id: player.id, confirm }, player);
    }}>
      <p role="alert">Deleting this account permanently removes its saved fighters, progress and match history. This cannot be undone.</p>
      <label>Type {name} to confirm
        <input autoFocus required type="text" autoComplete="off" autoCapitalize="none" spellCheck={false}
          value={confirm} disabled={busy} onChange={event => setConfirm(event.target.value)} />
      </label>
      <div className="player-admin-bar">
        <button className="danger-button" type="submit" disabled={busy || confirm !== name}>Delete permanently</button>
        <button className="secondary-button" type="button" disabled={busy} onClick={cancel}>Cancel</button>
      </div>
    </form>
  );
}

function Directory({ token, expire, showHistory, refreshHistory }) {
  const [directory, setDirectory] = useState(null);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [editor, setEditor] = useState(null);
  const [privateResult, setPrivateResult] = useState(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [flags, setFlags] = useState(null);

  // Keep account administration available even when activity reporting is offline.
  const players = directory?.players;
  useEffect(() => {
    setFlags(null);
    if (!players?.length) return;
    let active = true;
    const ids = players.map(player => player.id);
    accountRequest('admin-play-flags', { ids }, token).then(({ flags }) => {
      if (active) setFlags(new Map(flags.map(item => [item.id, item.internal])));
    }).catch(error => {
      if (!active) return;
      if (error.status === 401 || error.status === 403) expire();
      else setFlags(false);
    });
    return () => { active = false; };
  }, [players, token]);

  useEffect(() => {
    if (!privateResult) return;
    const timer = window.setTimeout(() => setPrivateResult(null), 120000);
    return () => window.clearTimeout(timer);
  }, [privateResult]);

  const limit = Number(draft ?? directory?.limit);
  const valid = Number.isInteger(limit) && limit >= 1 && limit <= 100;
  const changed = valid && limit !== directory?.limit;
  const pages = Math.max(1, Math.ceil((directory?.total ?? 0) / pageSize));
  const firstNumber = ((directory?.page ?? 1) - 1) * pageSize + 1;
  const emailDelivery = directory?.emailDelivery === true;

  function edit(next) {
    setPrivateResult(null);
    setFeedback(null);
    setEditor(next);
  }

  async function refresh(page, search) {
    const result = await accountRequest('admin-list', { page, search }, token);
    if (!Array.isArray(result?.players) || !Number.isInteger(result.limit) || !Number.isInteger(result.total)) {
      throw new Error('Couldn’t load the player list. Try again.');
    }
    const lastPage = Math.max(1, Math.ceil(result.total / pageSize));
    if (page > lastPage) return refresh(lastPage, search);
    setDirectory({ ...result, page, search });
    setRefreshFailed(false);
  }

  async function run(action, body, player) {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    setPrivateResult(null);
    let completed = false;
    try {
      if (action === 'admin-list') {
        setEditor(null);
        return await refresh(body.page, body.search);
      }
      const result = await accountRequest(action, body, token);
      setEditor(null);
      if (action === 'admin-play-classify') {
        if (result.ok !== true) throw new Error('Couldn’t confirm the change. Refresh the player list.');
        setFlags(new Map(flags).set(player.id, body.internal));
        setFeedback({ id: player.id, message: body.internal ? 'Marked as an internal tester.' : 'Marked as a player.' });
        refreshHistory();
      } else if (action === 'admin-limit') {
        setDirectory({ ...directory, limit });
        setDraft(null);
        setFeedback({ message: 'Login attempt limit saved.' });
      } else if (action === 'admin-unlock') {
        setDirectory({ ...directory, players: directory.players.map(item =>
          item.id === player.id ? { ...item, locked: false, failedAttempts: 0 } : item) });
        setFeedback({ id: player.id, message: 'Account unlocked.' });
      } else if (action === 'admin-reset') {
        setFeedback({ id: player.id, message: 'Password reset email requested.' });
      } else {
        completed = true;
        if (action === 'admin-add' || action === 'admin-invite') {
          if (action === 'admin-invite' && result.sent === true) {
            setFeedback({ message: `Invitation sent to ${result.email}.` });
          } else if (action === 'admin-invite' && !result.inviteUrl) {
            setFeedback({ error: true, message: 'Couldn’t confirm the invitation. Check the player list before trying again.' });
          } else setPrivateResult(result);
          setSearch('');
          await refresh(1, '');
        } else {
          const verb = { 'admin-archive': 'archived', 'admin-restore': 'restored', 'admin-delete': 'deleted' }[action];
          setFeedback({ message: `${playerName(player)} was ${verb}.` });
          if (action === 'admin-delete') refreshHistory(player.id);
          await refresh(directory.page, directory.search);
        }
      }
    } catch (error) {
      if (error.status === 401 || error.status === 403) expire();
      else if (completed) setRefreshFailed(true);
      else setFeedback({ id: player?.id, error: true, message: error.message || 'Couldn’t reach the account service. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  function load(page = 1, query = search.trim()) {
    return run('admin-list', { page, search: query });
  }

  useEffect(() => {
    // A discarded mount in development should not request private data.
    let active = true;
    queueMicrotask(() => { if (active) load(); });
    return () => { active = false; };
  }, []);

  function confirmAction(action, player, send = false) {
    const name = playerName(player);
    const prompt = {
      'admin-reset': `Send a password reset link to ${name}?`,
      'admin-unlock': `Unlock ${name} and clear failed login attempts?`,
      'admin-archive': `Archive ${name}? This signs the player out and blocks login. You can restore their account and saved progress later.`,
      'admin-restore': `Restore access for ${name} with their saved progress?`,
      'admin-invite': send
        ? `Email a new invitation to ${name}? The previous link will stop working.`
        : `Create a new invitation link for ${name}? The previous link will stop working. No email will be sent.`,
    }[action];
    if (!window.confirm(prompt)) return;
    const body = action === 'admin-invite' ? { email: player.email } : { id: player.id };
    if (send && emailDelivery) body.send = true;
    run(action, body, player);
  }

  function classify(player, internal) {
    const group = internal ? 'internal tests' : 'players';
    if (window.confirm(`Move ${playerName(player)}’s past and future activity to ${group}? Play recorded in a test tab stays in internal tests.`)) {
      run('admin-play-classify', { id: player.id, internal }, player);
    }
  }

  const notice = feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>;
  return (
    <>
      {directory && (
        <form className="player-admin-bar player-admin-limit" onSubmit={event => {
          event.preventDefault();
          if (changed) run('admin-limit', { limit });
        }}>
          <label>
            Failed logins before lockout
            <input type="number" inputMode="numeric" min="1" max="100" step="1" required
              disabled={busy} value={draft ?? directory.limit} onChange={event => {
                setDraft(event.target.value);
                setFeedback(null);
              }} />
          </label>
          <button type="submit" className="primary-button" disabled={busy || !changed}>Save limit</button>
          <p>{valid ? 'Applies to every player. Default is 10.' : 'Enter a whole number from 1 to 100.'}</p>
        </form>
      )}
      {directory && (
        <div className="player-admin-bar player-admin-create">
          <button type="button" className="secondary-button" disabled={busy}
            aria-expanded={editor === 'admin-add'} onClick={() => edit(editor === 'admin-add' ? null : 'admin-add')}>
            <UserPlus size={17} /> Add player
          </button>
          <button type="button" className="secondary-button" disabled={busy}
            aria-expanded={editor === 'admin-invite'} onClick={() => edit(editor === 'admin-invite' ? null : 'admin-invite')}>
            <Link2 size={17} /> Invite player
          </button>
          {directory.emailPaused && <p>Password reset emails are paused.</p>}
        </div>
      )}
      {(editor === 'admin-add' || editor === 'admin-invite') &&
        <CreatePlayer key={editor} action={editor} run={run} busy={busy} cancel={() => edit(null)} emailDelivery={emailDelivery} />}
      {privateResult && <PrivateResult result={privateResult} dismiss={() => setPrivateResult(null)} />}
      {directory && (
        <div className="player-admin-bar">
          <form className="player-admin-search" onSubmit={event => { event.preventDefault(); load(); }}>
            <input type="search" aria-label="Search players by username or email" placeholder="Username or email"
              autoComplete="off" maxLength={254} value={search} onChange={event => setSearch(event.target.value)} />
            <button className="secondary-button" type="submit" disabled={busy}>Search</button>
            <button className="secondary-button" type="button" disabled={busy} aria-label="Refresh player accounts"
              onClick={() => load(directory.page, directory.search)}><RefreshCw size={16} /></button>
          </form>
          <span className="player-admin-count">{directory.total} {directory.total === 1 ? 'player' : 'players'}</span>
        </div>
      )}
      {busy && <p role="status" className="player-admin-busy">{directory ? 'Updating accounts…' : 'Loading accounts…'}</p>}
      {!feedback?.id && notice}
      {refreshFailed && <p role="alert">The change was saved. Refresh the list to see the latest accounts.</p>}
      {flags && <p>Company accounts at @brocotech.ai default to internal testing. You can change a classification below.</p>}
      {flags === false && <p role="alert">Player classifications are unavailable. Refresh the player list to retry.</p>}
      {!directory && !busy && feedback && (
        <button type="button" className="secondary-button" onClick={() => load()}>Retry loading accounts</button>
      )}
      {directory?.players.length === 0 && <p>{directory.search ? 'No matching players.' : 'No players have registered yet.'}</p>}
      {directory?.players.length > 0 && (
        <ol className="player-admin-list" aria-label="Registered players" start={firstNumber} key={directory.page + ':' + directory.search}>
          {directory.players.map((player, index) => (
            <li key={player.id}>
              <div>
                <strong><span className="player-admin-number">{firstNumber + index}.</span> {player.handle || playerName(player)}</strong>
                {player.handle && <p>{player.email}</p>}
                <p>{player.username ? 'Username' : player.confirmed ? 'Email account' : 'Pending activation'}
                  {player.createdAt && <> · Joined <ActivityTime value={player.createdAt} /></>}</p>
                <div className="play-account-tools">
                  <button type="button" className="play-link" disabled={busy} onClick={() => showHistory(player)}
                    aria-label={`View activity for ${playerName(player)}`}>View activity</button>
                  {flags && flags.has(player.id) && <>
                    <span data-test={flags.get(player.id)}>{flags.get(player.id) ? 'Internal tester' : 'Player'}</span>
                    <button type="button" className="play-link" disabled={busy}
                      onClick={() => classify(player, !flags.get(player.id))}
                      aria-label={`Mark ${playerName(player)} as ${flags.get(player.id) ? 'a player' : 'an internal tester'}`}>
                      {flags.get(player.id) ? 'Mark as player' : 'Mark as tester'}
                    </button>
                  </>}
                </div>
                {feedback?.id === player.id && notice}
              </div>
              <div>
                <span data-locked={player.archived || player.locked}>{player.archived ? 'Archived' : player.locked ? 'Locked' : 'Unlocked'}</span>
                <p>{player.failedAttempts} failed {player.failedAttempts === 1 ? 'login' : 'logins'}</p>
              </div>
              {player.archived ? <div className="player-admin-actions">
                <button type="button" className="secondary-button" disabled={busy}
                  aria-label={`Restore ${playerName(player)}`} onClick={() => confirmAction('admin-restore', player)}>
                  <ArchiveRestore size={16} /> Restore
                </button>
                <button type="button" className="danger-button" disabled={busy}
                  aria-label={`Delete ${playerName(player)}`} onClick={() => edit(player.id)}>
                  <Trash2 size={16} /> Delete
                </button>
              </div> : <div className="player-admin-actions">
                {player.locked && <button type="button" className="secondary-button" disabled={busy}
                  aria-label={`Unlock ${playerName(player)}`} onClick={() => confirmAction('admin-unlock', player)}>
                  <Unlock size={16} /> Unlock
                </button>}
                {!player.username && !player.confirmed && <>
                  {emailDelivery && <button type="button" className="secondary-button" disabled={busy}
                    aria-label={`Resend invitation to ${player.email}`} onClick={() => confirmAction('admin-invite', player, true)}>
                    <Mail size={16} /> Resend invitation
                  </button>}
                  <button type="button" className="secondary-button" disabled={busy}
                    aria-label={`Create new invite link for ${player.email}`} onClick={() => confirmAction('admin-invite', player)}>
                    <Link2 size={16} /> New invite link
                  </button>
                </>}
                {!player.username && player.confirmed && !directory.emailPaused && <button type="button" className="secondary-button" disabled={busy}
                  aria-label={`Send password reset link to ${player.email}`} onClick={() => confirmAction('admin-reset', player)}>
                  <Mail size={16} /> Send reset link
                </button>}
                <button type="button" className="secondary-button" disabled={busy}
                  aria-label={`Archive ${playerName(player)}`} onClick={() => confirmAction('admin-archive', player)}>
                  <Archive size={16} /> Archive
                </button>
              </div>}
              {player.archived && editor === player.id && <DeletePlayer player={player} run={run} busy={busy} cancel={() => edit(null)} />}
            </li>
          ))}
        </ol>
      )}
      {directory && (pages > 1 || directory.page > 1) && (
        <div className="player-admin-bar">
          <button type="button" className="secondary-button" disabled={busy || directory.page <= 1}
            onClick={() => load(directory.page - 1, directory.search)}>Previous</button>
          <span>Page {directory.page} of {pages}</span>
          <button type="button" className="secondary-button" disabled={busy || directory.page >= pages}
            onClick={() => load(directory.page + 1, directory.search)}>Next</button>
        </div>
      )}
    </>
  );
}

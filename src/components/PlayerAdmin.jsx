import { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Mail, RefreshCw, Unlock } from 'lucide-react';
import { accountRequest } from '../playerApi.js';
import './PlayerAdmin.css';

const pageSize = 25;

export default function PlayerAdmin({ token, onExpired }) {
  if (!token || token === 'local') return null;
  return <AccountPanel key={token} token={token} onExpired={onExpired} />;
}

function AccountPanel({ token, onExpired }) {
  const [open, setOpen] = useState(false);
  const [expired, setExpired] = useState(false);
  // Hide the directory at the end of the signed Admin session, even if idle.
  useEffect(() => {
    const expires = Number(/^(\d{13})\./.exec(token)?.[1]);
    if (!expires) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [token]);
  useEffect(() => { if (expired) onExpired?.(); }, [expired, onExpired]);

  return (
    <section className="panel player-admin" aria-labelledby="player-admin-title">
      <div className="player-admin-bar">
        <div>
          <h2 id="player-admin-title">Player accounts</h2>
          {expired ? <p role="alert">Your session expired. Reopen Admin to sign in.</p>
            : <p>Find registered players, send password reset links and set the login attempt limit.</p>}
        </div>
        {!expired && (
          <button type="button" className="secondary-button" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <>Hide accounts <ChevronUp size={17} /></> : <>Manage accounts <ChevronDown size={17} /></>}
          </button>
        )}
      </div>
      {open && !expired && <Directory token={token} expire={() => setExpired(true)} />}
    </section>
  );
}

function Directory({ token, expire }) {
  const [directory, setDirectory] = useState(null);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const limit = Number(draft ?? directory?.limit);
  const valid = Number.isInteger(limit) && limit >= 1 && limit <= 100;
  const changed = valid && limit !== directory?.limit;
  const pages = Math.max(1, Math.ceil((directory?.total ?? 0) / pageSize));

  async function run(action, body, player) {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await accountRequest(action, body, token);
      if (action === 'admin-list') {
        if (!Array.isArray(result?.players) || !Number.isInteger(result.limit) || !Number.isInteger(result.total)) {
          throw new Error('Couldn’t load the player list. Try again.');
        }
        setDirectory({ ...result, page: body.page, search: body.search });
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
      }
    } catch (error) {
      if (error.status === 401 || error.status === 403) expire();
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

  function confirmAction(action, player) {
    const prompt = action === 'admin-reset'
      ? `Send a password reset link to ${player.email}?`
      : `Unlock ${player.email} and clear failed login attempts?`;
    if (window.confirm(prompt)) run(action, { id: player.id }, player);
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
        <div className="player-admin-bar">
          <form className="player-admin-search" onSubmit={event => { event.preventDefault(); load(); }}>
            <input type="search" aria-label="Search players by email" placeholder="Search by email"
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
      {!directory && !busy && feedback && (
        <button type="button" className="secondary-button" onClick={() => load()}>Retry loading accounts</button>
      )}
      {directory?.players.length === 0 && <p>{directory.search ? 'No players match that email.' : 'No players have registered yet.'}</p>}
      {directory?.players.length > 0 && (
        <ul className="player-admin-list" aria-label="Registered players" key={directory.page + ':' + directory.search}>
          {directory.players.map(player => (
            <li key={player.id}>
              <div>
                <strong>{player.email}</strong>
                <p>{player.confirmed ? 'Verified' : 'Email unverified'}{player.createdAt && ' · Joined ' + new Date(player.createdAt).toLocaleDateString()}</p>
                {feedback?.id === player.id && notice}
              </div>
              <div>
                <span data-locked={player.locked}>{player.locked ? 'Locked' : 'Unlocked'}</span>
                <p>{player.failedAttempts} failed {player.failedAttempts === 1 ? 'login' : 'logins'}</p>
              </div>
              <div className="player-admin-actions">
                {player.locked && <button type="button" className="secondary-button" disabled={busy}
                  aria-label={`Unlock ${player.email}`} onClick={() => confirmAction('admin-unlock', player)}>
                  <Unlock size={16} /> Unlock
                </button>}
                <button type="button" className="secondary-button" disabled={busy}
                  aria-label={`Send password reset link to ${player.email}`} onClick={() => confirmAction('admin-reset', player)}>
                  <Mail size={16} /> Send reset link
                </button>
              </div>
            </li>
          ))}
        </ul>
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

import { useEffect, useRef, useState } from 'react';
import { ChevronRight, UserRound, UsersRound, X } from 'lucide-react';
import { useOnlinePlayers } from '../useOnlinePlayers.js';
import './OnlinePlayers.css';

function OnlineDialog({ players, guests, summary, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  return (
    <dialog ref={dialog} className="online-players-dialog" aria-labelledby="online-players-title"
      onClose={onClose} onClick={event => { if (event.target === event.currentTarget) dialog.current.close(); }}>
      <div className="online-players-heading">
        <UsersRound size={24} aria-hidden="true" />
        <div>
          <h2 id="online-players-title">Online players</h2>
          <p role="status">{summary}</p>
        </div>
        <button type="button" className="icon-button" aria-label="Close online players" onClick={() => dialog.current.close()}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      {players.length + guests > 0 && (
        <ul className="online-players-list" tabIndex={0} aria-label="Active players">
          {players.map(({ name, mine }, index) => (
            <li key={index}>
              <UserRound size={18} aria-hidden="true" />
              <span><bdi>{name}</bdi>{mine && <strong> You</strong>}</span>
              <span className="online-player-status">Active</span>
            </li>
          ))}
          {guests > 0 && (
            <li>
              <UsersRound size={18} aria-hidden="true" />
              <span>{guests} {guests === 1 ? 'guest' : 'guests'}</span>
              <span className="online-player-status">Active</span>
            </li>
          )}
        </ul>
      )}
    </dialog>
  );
}

export default function OnlinePlayers({ account }) {
  const [open, setOpen] = useState(false);
  const { players, guests, status } = useOnlinePlayers(account);
  const ready = status === 'ready';
  const total = players.length + guests;
  const label = ready ? `${total} online` : status === 'loading' ? 'Online…' : 'Online —';
  const summary = status === 'loading' ? 'Checking who’s online…'
    : !ready ? 'Player list unavailable. Reconnecting…'
    : total ? `${total} ${total === 1 ? 'player' : 'players'} active now` : 'No players online right now.';

  return <>
    <button type="button" className="online-players-trigger" data-status={status} aria-haspopup="dialog"
      aria-label={`Online players, ${ready ? label : summary}`} onClick={() => setOpen(true)}>
      <UsersRound size={16} aria-hidden="true" />
      {label}
      <ChevronRight size={14} aria-hidden="true" />
    </button>
    {open && <OnlineDialog players={ready ? players : []} guests={ready ? guests : 0}
      summary={summary} onClose={() => setOpen(false)} />}
  </>;
}

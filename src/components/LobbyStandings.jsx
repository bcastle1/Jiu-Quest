import { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, RefreshCw, Trophy, X } from 'lucide-react';
import { beltColors, beltLabels } from '../data/curriculum.js';
import { formatWinRate } from '../matchRecord.js';
import { displayStanding, useStandings } from './Leaderboard.jsx';

const number = new Intl.NumberFormat('en-US').format;
const updated = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const record = score => score ? <>{score.wins}–{score.losses}<small> {formatWinRate(score)}</small></> : '—';

function Rows({ leaders, full, error }) {
  return <span className="hall-ranklist">
    <span className="hall-rankline hall-columns">
      <span>#</span><span>Fighter</span><span>Belt</span><span>Academy</span><span>Tournament</span><span>Points</span>
    </span>
    {leaders.slice(0, full ? leaders.length : 5).map(row => {
      const { place, primaryName, character, online, belt, score, records } = displayStanding(row);
      return <span className="hall-rankline" data-place={place} key={place}>
        <strong>{place}</strong>
        <span className="hall-name"><bdi>{primaryName}</bdi>
          {!error && online && <i aria-label="Online" role="img" />}
          {character && character !== primaryName && <small><bdi>{character}</bdi></small>}
        </span>
        <span className="hall-belt"><i style={{ background: beltColors[belt] }} />{beltLabels[belt]}</span>
        <span>{record(records?.academy)}</span><span>{record(records?.tournament)}</span>
        <strong>{number(score)}</strong>
      </span>;
    })}
  </span>;
}

export default function LobbyStandings({ panel, expanded, inactive, onExpand, onClose }) {
  const [stamp, setStamp] = useState(null);
  const mark = useCallback(() => setStamp(Date.now()), []);
  const [visible, setVisible] = useState(false);
  const enabled = expanded || (visible && !inactive);
  // Only request public standings. Never send roster data to the renderer.
  const { board, busy, error, refresh } = useStandings({ enabled }, mark);
  const leaders = board?.leaders ?? [];
  const close = useRef(null);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, [panel]);
  useEffect(() => {
    if (expanded) close.current?.focus();
  }, [expanded]);
  useEffect(() => {
    if (!enabled || busy) return;
    const timer = setTimeout(() => {
      if (!document.hidden && navigator.onLine) refresh();
    }, error ? 15000 : 5000);
    return () => clearTimeout(timer);
  }, [enabled, busy, refresh, error, stamp]);
  const status = <span className="hall-sync" data-offline={error}>
    <i />{error ? 'Offline' : !stamp ? 'Connecting' : 'Live'}{stamp && ' · ' + updated.format(stamp)}
  </span>;
  const empty = <span className="hall-no-ranks">
    {error ? 'Standings unavailable' : busy ? 'Loading standings…' : 'No ranked fighters yet'}
  </span>;
  return <>
    <button ref={panel} className="hall-wall" type="button" inert={inactive || expanded} onClick={onExpand} aria-label="Open wall leaderboard">
      <span className="hall-board-title"><Trophy size={44} /> JiuQuest leaderboard {status}</span>
      {leaders.length ? <Rows leaders={leaders} error={error} /> : empty}
      <span className="hall-board-bottom"><span>Wins – Losses · Win rate</span> View all standings <Maximize2 size={22} /></span>
    </button>
    {expanded && <div className="hall-ranks" role="region" aria-label="Full leaderboard">
      <header><h2>JiuQuest leaderboard</h2>
        <button type="button" onClick={refresh} disabled={busy} aria-label="Refresh leaderboard"><RefreshCw size={19} /></button>
        <button type="button" ref={close} onClick={onClose} aria-label="Close leaderboard"><X size={22} /></button>
      </header>
      <div className="hall-score-status">{status} <span>Wins – Losses · Win rate</span></div>
      {leaders.length ? <Rows leaders={leaders} error={error} full /> : empty}
    </div>}
  </>;
}

import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Trophy, UserRound } from 'lucide-react';
import { beltColors, beltLabels } from '../data/curriculum.js';
import { accountRequest } from '../playerApi.js';
import { athleteHeadPicture } from '../unreal/athleteHeads.js';
import { shavedCrownFace } from '../unreal/shavedCrown.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import './Leaderboard.css';

const number = new Intl.NumberFormat('en-US').format;
const points = value => `${number(value)} ${value === 1 ? 'point' : 'points'}`;

function FighterFace({ portrait }) {
  const frame = useRef(null);
  const [nearby, setNearby] = useState(false);
  const picture = portrait && athleteHeadPicture(portrait);
  const preset = picture && !picture.head && !picture.hair && !portrait.athleteSkinTone
    && !portrait.athleteFacialHair && !shavedCrownFace(picture.key) && picture.base;
  // A native face needs just the studio base. Defer the extra custom layers
  // until the player scrolls near this row.
  useEffect(() => {
    if (!portrait || preset || nearby) return;
    if (!window.IntersectionObserver) return setNearby(true);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNearby(true);
    }, { rootMargin: '200px' });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [portrait, preset, nearby]);
  return (
    <span ref={frame} className="mini-portrait leaderboard-face" aria-hidden="true">
      <UserRound size={22} />
      {preset ? <img src={preset} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true; }} />
        : nearby && <UnrealAthlete fighter={portrait} />}
    </span>
  );
}

function CurrentRank({ belt, stripes }) {
  return (
    <span className="leaderboard-rank">
      <span className="leaderboard-belt" aria-hidden="true" style={{ backgroundColor: beltColors[belt] }}>
        <span>{Array.from({ length: stripes }, (_, n) => <i key={n} />)}</span>
      </span>
      <span>{beltLabels[belt]} · {stripes} {stripes === 1 ? 'stripe' : 'stripes'}</span>
    </span>
  );
}

function Standing({ row, owned }) {
  const { place, character, name, portrait, belt, stripes, score, matches, wins } = row;
  return (
    <tr data-place={place} data-mine={Boolean(owned)} data-active={owned?.active}>
      <td><span className="leaderboard-place">{place ? number(place) : '—'}</span></td>
      <th scope="row">
        <span className="leaderboard-fighter">
          <FighterFace key={JSON.stringify(portrait)} portrait={portrait} />
          <span>
            <bdi>{character || 'No fighter selected'}</bdi>
            {owned && <span className="leaderboard-you">{owned.active ? 'Active' : 'Yours'}</span>}
            {!place ? <span className="leaderboard-player">Unranked</span>
              : name && <bdi className="leaderboard-player">{name}</bdi>}
            <small className="leaderboard-compact">
              <CurrentRank belt={belt} stripes={stripes} />
              {number(matches)} {matches === 1 ? 'match' : 'matches'} · {number(wins)} {wins === 1 ? 'win' : 'wins'}
            </small>
          </span>
        </span>
      </th>
      <td className="leaderboard-detail">
        <CurrentRank belt={belt} stripes={stripes} />
      </td>
      <td className="leaderboard-detail">{number(matches)}</td>
      <td className="leaderboard-detail">{number(wins)}</td>
      <td className="leaderboard-score">{number(score)}</td>
    </tr>
  );
}

function ScoringGuide({ weights: w }) {
  return (
    <details>
      <summary>How points work</summary>
      <p>Each fighter earns points independently. Any number of your fighters can reach the top 10.
        Fighters need at least one point to rank.</p>
      <div className="leaderboard-guide">
        <div>
          <h3>Arena</h3>
          <p>Each completed match earns that fighter <strong>{points(w.match)}</strong>.
            A win adds <strong>{number(w.win)}</strong> on Easy, <strong>{number(w.win + w.traditional)}</strong> on Traditional
            or <strong>{number(w.win + w.legendary)}</strong> on Legendary. Older wins without a recorded mode get the Easy bonus.</p>
        </div>
        <div>
          <h3>Rank</h3>
          <p>Each stripe earns <strong>{points(w.stripe)}</strong>.
            A belt promotion adds <strong>{points(w.belt)}</strong> and the fighter keeps their stripe points.</p>
        </div>
        <div>
          <h3>Training</h3>
          <p>Each clean rep earns <strong>{points(w.rep)}</strong>. For each technique, the fighter earns
            <strong> {points(w.learned)}</strong> at 5 reps and <strong>{points(w.mastered)}</strong> more at 50.</p>
        </div>
      </div>
      <p>Starter matches, stripes and training credits don’t count toward your score.</p>
    </details>
  );
}

export function Leaderboard({ token, syncStatus, version }) {
  const [board, setBoard] = useState(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  const [request, setRequest] = useState(0);
  const refresh = () => setRequest(value => value + 1);

  useEffect(() => {
    const resume = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(false);
    accountRequest('leaderboard', {}, token).then(result => {
      if (!cancelled) setBoard(result);
    }).catch(() => {
      if (!cancelled) setError(true);
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => { cancelled = true; };
  }, [token, syncStatus, version, request]);

  const { leaders = [], weights } = board ?? {};
  const self = token && board?.self;
  const roster = token ? (board?.roster ?? []) : [];
  // Multiple fighters can share a name or have no public player name.
  // Only ranked places are unique across both lists.
  const owned = new Map(roster.filter(row => row.place).map(row => [row.place, row]));
  const outside = roster.filter(row => !row.place || !leaders.some(leader => leader.place === row.place));
  return (
    <section className="panel leaderboard" aria-labelledby="leaderboard-title">
      <div className="leaderboard-heading">
        <Trophy size={26} aria-hidden="true" />
        <div>
          <h2 id="leaderboard-title">Top 10 leaderboard</h2>
          {self ? <p>Active fighter <strong><bdi>{self.character}</bdi></strong> · {self.place ? '#' + number(self.place) : 'Unranked'} · {points(self.score)}</p>
            : <p>Every fighter ranks separately.{!token && ' Log in to track your roster.'}</p>}
        </div>
        <button className="secondary-button" type="button" onClick={refresh} disabled={busy}
          aria-label="Refresh leaderboard" title="Refresh leaderboard">
          <RefreshCw size={16} aria-hidden="true" /><span>Refresh</span>
        </button>
      </div>
      {error && <p role="status">{board ? 'Showing the last available scores.' : 'Leaderboard unavailable.'} Try refreshing in a moment.</p>}
      {!board && busy && <p role="status">Loading scores…</p>}
      {board && !leaders.length && <p role="status">No ranked fighters yet. Train or finish an Arena match to earn points.</p>}
      {(leaders.length > 0 || outside.length > 0) && (
        <table aria-labelledby="leaderboard-title" aria-busy={busy}>
          <thead>
            <tr>
              <th scope="col" aria-label="Place">#</th>
              <th scope="col">Fighter / Player</th>
              <th scope="col" className="leaderboard-detail">Current rank</th>
              <th scope="col" className="leaderboard-detail">Matches</th>
              <th scope="col" className="leaderboard-detail">Wins</th>
              <th scope="col">Score</th>
            </tr>
          </thead>
          {leaders.length > 0 && (
            <tbody className="leaderboard-leaders">
              {leaders.map(row => <Standing key={row.place} row={row} owned={owned.get(row.place)} />)}
            </tbody>
          )}
          {outside.length > 0 && (
            <tbody className="leaderboard-roster">
              <tr><th scope="rowgroup" colSpan={6}>{leaders.length ? 'Your fighters outside the top 10' : 'Your fighters'}</th></tr>
              {outside.map(row => <Standing key={row.fighterId} row={row} owned={row} />)}
            </tbody>
          )}
        </table>
      )}
      <div className="leaderboard-footer">
        {weights && <ScoringGuide weights={weights} />}
        {token && <p>Choose what to share in Account → Username &amp; leaderboard.</p>}
      </div>
    </section>
  );
}

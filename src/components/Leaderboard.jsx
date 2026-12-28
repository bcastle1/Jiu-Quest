import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Trophy, UserRound } from 'lucide-react';
import { beltColors, beltLabels } from '../data/curriculum.js';
import { accountRequest } from '../playerApi.js';
import { athleteHeadPicture } from '../unreal/athleteHeads.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import './Leaderboard.css';

const number = new Intl.NumberFormat('en-US').format;
const points = value => `${number(value)} ${value === 1 ? 'point' : 'points'}`;

function FighterFace({ portrait }) {
  const frame = useRef(null);
  const [nearby, setNearby] = useState(false);
  const picture = portrait && athleteHeadPicture(portrait);
  const preset = picture && !picture.head && !picture.hair && !portrait.athleteSkinTone
    && !portrait.athleteFacialHair && picture.base;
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

function Standing({ row, mine }) {
  const { place, character, name, portrait, belt, stripes, score, matches, wins } = row;
  return (
    <tr data-place={place} data-mine={mine}>
      <td><span className="leaderboard-place">{number(place)}</span></td>
      <th scope="row">
        <span className="leaderboard-fighter">
          <FighterFace key={JSON.stringify(portrait)} portrait={portrait} />
          <span>
            <bdi>{character || 'No fighter selected'}</bdi>{mine && <span className="leaderboard-you">You</span>}
            {name && <bdi className="leaderboard-player">{name}</bdi>}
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
      <div className="leaderboard-guide">
        <div>
          <h3>Arena</h3>
          <p>Each match you finish with any fighter earns <strong>{points(w.match)}</strong>.
            A win adds <strong>{number(w.win)}</strong> on Easy, <strong>{number(w.win + w.traditional)}</strong> on Traditional
            or <strong>{number(w.win + w.legendary)}</strong> on Legendary. Older wins without a recorded mode get the Easy bonus.</p>
        </div>
        <div>
          <h3>Rank</h3>
          <p>Each stripe earns <strong>{points(w.stripe)}</strong>. We count the most stripes you’ve earned on one fighter.
            A belt promotion adds <strong>{points(w.belt)}</strong> and you keep your stripe points.</p>
        </div>
        <div>
          <h3>Training</h3>
          <p>Each clean rep earns <strong>{points(w.rep)}</strong>. We use your best count per technique.
            Earn <strong>{points(w.learned)}</strong> at 5 reps and <strong>{points(w.mastered)}</strong> more at 50.</p>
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

  const { leaders = [], self, weights } = board ?? {};
  const outside = self && !leaders.some(row => row.place === self.place);
  return (
    <section className="panel leaderboard" aria-labelledby="leaderboard-title">
      <div className="leaderboard-heading">
        <Trophy size={26} aria-hidden="true" />
        <div>
          <h2 id="leaderboard-title">Top 10 leaderboard</h2>
          {self ? <p>Your place <strong>#{number(self.place)}</strong> · {points(self.score)}</p>
            : <p>{token ? 'Overall scores for registered players' : 'Log in to track your place.'}</p>}
        </div>
        <button className="secondary-button" type="button" onClick={refresh} disabled={busy}
          aria-label="Refresh leaderboard" title="Refresh leaderboard">
          <RefreshCw size={16} aria-hidden="true" /><span>Refresh</span>
        </button>
      </div>
      {error && <p role="status">{board ? 'Showing the last available scores.' : 'Leaderboard unavailable.'} Try refreshing in a moment.</p>}
      {!board && busy && <p role="status">Loading scores…</p>}
      {board && !leaders.length && <p role="status">No scores yet. Train or complete an Arena match with a registered account to earn points.</p>}
      {leaders.length > 0 && (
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
          <tbody>
            {leaders.map(row => <Standing key={row.place} row={row} mine={row.place === self?.place} />)}
          </tbody>
          {outside && <tfoot><Standing row={self} mine /></tfoot>}
        </table>
      )}
      <div className="leaderboard-footer">
        {weights && <ScoringGuide weights={weights} />}
        {token && <p>Choose what to share in Account → Username &amp; leaderboard.</p>}
      </div>
    </section>
  );
}

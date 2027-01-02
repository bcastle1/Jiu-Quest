import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, ListOrdered, RefreshCw, Trophy, UserRound, X } from 'lucide-react';
import { beltColors, beltLabels } from '../data/curriculum.js';
import { leaderboardSize, leaderboardUsernameLimit, storedFighterLimit, tournamentBonuses, tournamentPoints } from '../leaderboardWeights.js';
import { maxRivalDifficulty, minRivalDifficulty, rivalLossStep, rivalWinCredit } from '../rivalDifficulty.js';
import { accountRequest } from '../playerApi.js';
import { formatWinRate, leaderboardRecords } from '../matchRecord.js';
import { presenceUpdated } from '../useOnlinePlayers.js';
import { athleteHeadPicture } from '../unreal/athleteHeads.js';
import { shavedCrownFace } from '../unreal/shavedCrown.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import FighterProfileDialog from './FighterProfileDialog.jsx';
import './Leaderboard.css';

const number = new Intl.NumberFormat('en-US').format;
const points = value => `${number(value)} ${Math.abs(value) === 1 ? 'point' : 'points'}`;

// The service only supplies a name where the player chose to share it.
// Keep the fighter visible because one account can hold several places.
function displayStanding(row) {
  const fighter = row.character || 'No fighter selected';
  const isEmail = row.name?.includes('@');
  const limit = isEmail ? 10 : leaderboardUsernameLimit;
  const shared = row.place && row.place <= limit ? row.name : null;
  const username = isEmail ? null : shared;
  const primaryName = username || fighter;
  const secondaryName = username ? fighter : shared;
  return {
    ...row, primaryName, records: leaderboardRecords(row),
    secondaryName: secondaryName === primaryName ? null : secondaryName,
    scoreName: username && username !== fighter ? `${username} (${fighter})` : fighter,
  };
}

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
      <span className="leaderboard-belt" aria-hidden="true" style={{ '--belt-color': beltColors[belt] }}>
        <span>{Array.from({ length: stripes }, (_, n) => <i key={n} />)}</span>
      </span>
      <span>{beltLabels[belt]} · {stripes} {stripes === 1 ? 'stripe' : 'stripes'}</span>
    </span>
  );
}

const scoreGroups = counts => [
  [counts.tournament || counts.lossTournament || counts.tournamentPenalty ? 'Matches' : 'Academy', {
    match: 'Completed matches', win: 'All wins', traditional: 'Traditional wins',
    legendary: 'Legendary wins', rivalDifficulty: 'Rival bonus on wins',
    lossTraditional: 'Traditional losses', lossLegendary: 'Legendary losses', lossRival: 'Rival bonus on losses',
    ...(counts.tournament && { tournament: 'Tournament win bonus' }),
    ...(counts.lossTournament && { lossTournament: 'Tournament loss bonus' }),
    ...(counts.tournamentPenalty && { tournamentPenalty: 'Tournament forfeits and disconnects' }),
  }],
  ['Rank', { stripe: 'Earned stripes', belt: 'Belt promotions' }],
  ['Training', { rep: 'Clean reps', learned: 'Techniques learned', mastered: 'Techniques mastered' }],
];

function ScoreButton({ row, onSelect, inline = false }) {
  const label = inline ? points(row.score) : number(row.score);
  if (!row.counts) return <span className={inline ? undefined : 'leaderboard-score'}>{label}</span>;
  return (
    <button type="button" className={inline ? 'leaderboard-score-link' : 'leaderboard-score'}
      aria-label={points(row.score) + ' · Score breakdown for ' + row.scoreName}
      aria-haspopup="dialog" onClick={() => onSelect(row)}>
      {label}{!inline && <ChevronRight size={15} aria-hidden="true" />}
    </button>
  );
}

function ScoreBreakdown({ row, weights, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);
  const { scoreName, place, portrait, counts, score } = row;
  const rates = { ...weights, ...tournamentBonuses(weights), tournamentPenalty: -tournamentPoints(weights).loss };
  const amount = key => counts[key] * rates[key];
  return (
    <dialog ref={dialog} className="score-breakdown" aria-labelledby="score-title" onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) dialog.current.close(); }}>
      <div className="score-heading">
        <FighterFace portrait={portrait} />
        <div id="score-title">
          <span>Score breakdown · {place ? '#' + number(place) : 'Unranked'}</span>
          <bdi>{scoreName}</bdi>
        </div>
        <button type="button" aria-label="Close score breakdown" onClick={() => dialog.current.close()}>
          <X size={21} aria-hidden="true" />
        </button>
      </div>
      <div className="score-groups">
        {scoreGroups(counts).map(([title, labels]) => (
          <div className="score-group" key={title}>
            <h3>{title}<span>{points(Object.keys(labels).reduce((sum, key) => sum + amount(key), 0))}</span></h3>
            <dl>
              {Object.entries(labels).map(([key, label]) => (
                <div key={key} data-factor={key} className={amount(key) > 0 ? 'earned' : undefined}>
                  <dt>{label}</dt>
                  <dd>
                    <span className="score-math">{number(counts[key])} × {number(rates[key])}</span>
                    <span className="score-value" style={amount(key) < 0 ? { color: 'var(--red)' } : undefined}>{number(amount(key))}</span>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
        {(counts.tournament || counts.lossTournament) > 0 &&
          <p>Completed Tournament matches and wins count toward the match totals. Tournament bonuses appear separately.</p>}
        {counts.tournamentPenalty > 0 &&
          <p>Each forfeit or disconnect counts as a loss and deducts the full point value of a Tournament loss. Only the fighter who stays earns match points.</p>}
        <p>Rival bonuses count each level above {minRivalDifficulty} on a win and each full set of {rivalLossStep} levels
          above {minRivalDifficulty} on a loss. These bonuses stack with match and mode points.
          Techniques earn bonuses at 5 and 50 reps. Starter credits are excluded.</p>
      </div>
      <div className="score-total">Total score <strong>{points(score)}</strong></div>
    </dialog>
  );
}

function ProfileLink({ row, onProfile, children }) {
  if (!row.profile) return <span className="leaderboard-fighter">{children}</span>;
  return (
    <button type="button" className="leaderboard-fighter leaderboard-profile-link"
      aria-haspopup="dialog" onClick={() => onProfile(row)}>
      <span className="sr-only">View fighter profile for </span>
      {children}
    </button>
  );
}

function OnlineDot({ row }) {
  return row.online === true
    ? <span className="leaderboard-online" role="img" aria-label="Player online" title="Player online" />
    : null;
}

function ModeRecord({ mode, records, labeled = false }) {
  const name = mode === 'academy' ? 'Academy' : 'Tournament';
  const record = records?.[mode];
  const won = record && number(record.wins);
  const lost = record && number(record.losses);
  const rate = record && formatWinRate(record);
  const rateLabel = record && (record.wins || record.losses) ? `${rate} win rate` : 'no matches';
  const label = record
    ? `${name}, ${won} ${record.wins === 1 ? 'win' : 'wins'}, ${lost} ${record.losses === 1 ? 'loss' : 'losses'}, ${rateLabel}`
    : `${name} record unavailable`;
  return (
    <span className="leaderboard-mode" data-mode={mode} role="img" aria-label={label} title={label}>
      {labeled && <span className="leaderboard-mode-name">{name}</span>}
      {record ? <span className="leaderboard-results">
        <span>{won} W</span>{' '}<span>{lost} L</span>
        <span className="leaderboard-win-rate">{rate}</span>
      </span> : '—'}
    </span>
  );
}

function Standing({ row, owned, onSelect, onProfile }) {
  const { place, primaryName, secondaryName, portrait, belt, stripes, matches, records } = row;
  return (
    <tr data-place={place} data-mine={Boolean(owned)} data-active={owned?.active}>
      <td><span className="leaderboard-place">{place ? number(place) : '—'}</span></td>
      <th scope="row">
        <ProfileLink row={row} onProfile={onProfile}>
          <span className="leaderboard-portrait">
            <FighterFace key={JSON.stringify(portrait)} portrait={portrait} />
            <OnlineDot row={row} />
          </span>
          <span>
            <bdi className="leaderboard-name">{primaryName}</bdi>
            {owned && <span className="leaderboard-you">{owned.active ? 'Active' : 'Yours'}</span>}
            {!place ? <span className="leaderboard-player">Unranked</span>
              : secondaryName && <bdi className="leaderboard-player">{secondaryName}</bdi>}
            <small className="leaderboard-compact">
              <CurrentRank belt={belt} stripes={stripes} />
            </small>
          </span>
          <small className="leaderboard-record">
            <ModeRecord mode="academy" records={records} labeled />
            <ModeRecord mode="tournament" records={records} labeled />
          </small>
        </ProfileLink>
      </th>
      <td className="leaderboard-detail">
        <CurrentRank belt={belt} stripes={stripes} />
      </td>
      <td className="leaderboard-detail"><ModeRecord mode="academy" records={records} /></td>
      <td className="leaderboard-detail"><ModeRecord mode="tournament" records={records} /></td>
      <td className="leaderboard-detail leaderboard-total">{number(matches)}</td>
      <td>
        <ScoreButton row={row} onSelect={onSelect} />
        <small className="leaderboard-compact leaderboard-total">{number(matches)} {matches === 1 ? 'match' : 'matches'}</small>
      </td>
    </tr>
  );
}

function StandingsTable({ title, rows, owned, busy, onSelect, onProfile }) {
  return (
    <table aria-labelledby={title} aria-busy={busy}>
      <thead>
        <tr>
          <th scope="col" aria-label="Place">#</th>
          <th scope="col">Player / Fighter</th>
          <th scope="col" className="leaderboard-detail">Current rank</th>
          <th scope="col" className="leaderboard-detail">Academy</th>
          <th scope="col" className="leaderboard-detail">Tournament</th>
          <th scope="col" className="leaderboard-detail">Total matches</th>
          <th scope="col">Score</th>
        </tr>
      </thead>
      <tbody className="leaderboard-leaders">
        {rows.map(row => <Standing key={row.place} row={row} owned={owned.get(row.place)}
          onSelect={onSelect} onProfile={onProfile} />)}
      </tbody>
    </table>
  );
}

function rankingRule(limit) {
  return limit === 1
    ? `Only the highest-ranked fighter from each account can appear in the Top ${leaderboardSize}.`
    : `Up to ${limit} fighters per account can appear in the Top ${leaderboardSize}, starting with the highest scores.`;
}

function LeaderboardDialog({ rows, limit, onClose, ...tableProps }) {
  const dialog = useRef(null);
  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="leaderboard-dialog" aria-labelledby="full-leaderboard-title" onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) dialog.current.close(); }}>
      <div className="score-heading">
        <Trophy size={24} aria-hidden="true" />
        <h2 id="full-leaderboard-title">Top {leaderboardSize} fighters</h2>
        <button type="button" aria-label="Close leaderboard" onClick={() => dialog.current.close()}>
          <X size={21} aria-hidden="true" />
        </button>
      </div>
      <div className="leaderboard-scroll">
        <StandingsTable title="full-leaderboard-title" rows={rows} {...tableProps} />
        <p>{rankingRule(limit)}</p>
      </div>
    </dialog>
  );
}

function ScoringGuide({ weights: w, limit }) {
  const tournament = tournamentPoints(w);
  return (
    <details>
      <summary>How points work</summary>
      <p>Each fighter earns points independently. {rankingRule(limit)}
        Fighters need at least one point to rank.</p>
      <p>Each win rate uses only that mode’s wins and losses. A dash means there’s no win rate to show yet.</p>
      <div className="leaderboard-guide">
        <div>
          <h3>Academy</h3>
          <p>Each completed match earns that fighter <strong>{points(w.match)}</strong>.
            A win adds <strong>{number(w.win)}</strong> on Easy, <strong>{number(w.win + w.traditional)}</strong> on Traditional
            or <strong>{number(w.win + w.legendary)}</strong> on Legendary. Older wins without a recorded mode get the Easy bonus.</p>
          <p>Each win earns <strong>{points(w.rivalDifficulty)}</strong> per rival difficulty level above {minRivalDifficulty}.
            Beating a difficulty 83 rival adds <strong>{points(rivalWinCredit({ difficulty: 83 }) * w.rivalDifficulty)}</strong>.
            Wins without a recorded rival difficulty earn no rival bonus.</p>
          <p>A loss adds <strong>{points(w.lossTraditional)}</strong> on Traditional
            or <strong>{points(w.lossLegendary)}</strong> on Legendary. In any mode, a loss also earns
            <strong> {points(w.lossRival)}</strong> for every full {rivalLossStep} difficulty levels above {minRivalDifficulty}.
            Older losses without these details earn only the match points.</p>
        </div>
        <div>
          <h3>Tournament</h3>
          <p>Against another player, a win earns <strong>{points(tournament.win)}</strong> and a loss earns
            <strong> {points(tournament.loss)}</strong>. Compared with a Legendary match against a difficulty {maxRivalDifficulty} rival,
            you earn 5 more points for a win and 2 more for a loss.</p>
          <p>If you forfeit or disconnect, you lose <strong>{points(tournament.loss)}</strong> and the match counts as a loss. Staying away from Tournament
            for more than two minutes counts as a disconnect. If your opponent forfeits or disconnects and you stay,
            you earn all <strong>{points(tournament.win)}</strong> for the win. A draw leaves your score unchanged.</p>
        </div>
        <div>
          <h3>Rank</h3>
          <p>Each stripe at 25%, 50%, 75% and 100% earns <strong>{points(w.stripe)}</strong>.
            After the fourth stripe, beat the next belt or higher in a new match to earn
            <strong> {points(w.belt)}</strong> for promotion and keep your stripe points.</p>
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

// Standings expose no public fighter ID. Follow a unique, unchanged public
// record through a re-rank, or close the detail if the match is uncertain.
// An owner's roster ID stays local and is never passed to the public dialogs.
function detailKey(board, row, summary) {
  const owner = board.roster?.find(item => summary ? item.active : item.place === row.place);
  if (owner?.fighterId) return 'owned:' + owner.fighterId;
  const { character, name, portrait, belt, stripes, matches, wins, counts, profile } = row;
  return JSON.stringify([character, name, portrait, belt, stripes, matches, wins, counts, profile]);
}

function refreshDetail(detail, board) {
  if (!detail || !detail.key) return null;
  const rows = detail.summary ? [board.self] : board.leaders;
  const matches = rows.filter(row => row && detailKey(board, row, detail.summary) === detail.key);
  const row = matches.length === 1 && matches[0];
  if (!row || (detail.profile && !row.profile) || (detail.score && !row.counts)) return null;
  return { ...detail, row };
}

export function useStandings({ token, syncStatus, version, enabled = true }, onUpdate) {
  const [board, setBoard] = useState(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  const [request, setRequest] = useState(0);
  const refresh = () => setRequest(value => value + 1);

  useEffect(() => {
    if (!enabled) return;
    // Follow signed-in presence heartbeats. Keep a slower refresh for
    // guest-only traffic and when the online list is unavailable.
    let timer;
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(resume, 60000);
    }
    function resume() {
      if (!document.hidden && navigator.onLine) refresh();
      schedule();
    }
    function offline() { setError(true); }
    schedule();
    window.addEventListener(presenceUpdated, resume);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(presenceUpdated, resume);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setBusy(true);
    accountRequest('leaderboard', {}, token).then(result => {
      if (cancelled) return;
      setError(!navigator.onLine);
      setBoard(result);
      onUpdate?.(result);
    }).catch(() => {
      if (!cancelled) setError(true);
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => { cancelled = true; };
  }, [enabled, token, syncStatus, version, request, onUpdate]);

  return { board, busy, error, refresh };
}

export function Leaderboard({ token, username, syncStatus, version, fighters = [], onRoster }) {
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState(null);
  const update = useCallback(result => {
    setDetail(current => refreshDetail(current, result));
    if (token) onRoster?.(result.roster);
  }, [token, onRoster]);
  const { board, busy, error, refresh } = useStandings({ token, syncStatus, version }, update);

  const { weights } = board ?? {};
  const limit = storedFighterLimit(board);
  const roster = token ? (board?.roster ?? []) : [];
  // Multiple fighters can share a name or have no public player name.
  // Only ranked places are unique across both lists.
  const owned = new Map(roster.filter(row => row.place).map(row => [row.place, row]));
  // Only the signed-in owner receives roster IDs. Show their own fighter's
  // current name here, even if they use a different public leaderboard name.
  const standing = (row, owner) => {
    const fighter = owner && fighters.find(item => item.id === owner.fighterId);
    return displayStanding({ ...row, character: fighter ? fighter.name : row.character, online: !error && row.online === true });
  };
  const leaders = (board?.leaders ?? []).map(row => standing(row, owned.get(row.place)));
  const active = roster.find(row => row.active);
  const self = token && board?.self && standing(board.self, active);
  function openDetail(displayed, profile) {
    const summary = displayed === self;
    const row = summary ? board.self : board.leaders.find(item => item.place === displayed.place);
    const key = detailKey(board, row, summary);
    const opened = { row, summary, profile, score: !profile, key };
    // Two anonymous fighters may already share every public field.
    setDetail(refreshDetail(opened, board) ?? { ...opened, key: null });
  }
  const current = detail && standing(detail.row, detail.summary ? active : owned.get(detail.row.place));
  const inspect = row => openDetail(row, false);
  const openProfile = row => openDetail(row, true);
  const tableProps = { owned, busy, onSelect: inspect, onProfile: openProfile };
  return (
    <section className="panel leaderboard" aria-labelledby="leaderboard-title">
      <div className="leaderboard-heading">
        <Trophy size={26} aria-hidden="true" />
        <div>
          <h2 id="leaderboard-title">Top 5 fighters</h2>
          {self ? <p><OnlineDot row={self} />{username && username !== self.character && <><strong><bdi>{username}</bdi></strong> · </>}Active fighter {self.profile
            ? <button type="button" className="leaderboard-profile-summary" aria-haspopup="dialog"
                onClick={() => openProfile(self)}><bdi>{self.character}</bdi></button>
            : <strong><bdi>{self.character}</bdi></strong>} · {self.place ? '#' + number(self.place) : 'Unranked'} · <ScoreButton row={self} onSelect={inspect} inline /></p>
            : <p>Every fighter ranks separately.{!token && ' Log in to track your roster.'}</p>}
          {self?.records && <div className="leaderboard-summary-record">
            <ModeRecord mode="academy" records={self.records} labeled />
            <ModeRecord mode="tournament" records={self.records} labeled />
          </div>}
        </div>
        <button className="secondary-button" type="button" onClick={refresh} disabled={busy}
          aria-label="Refresh leaderboard" title="Refresh leaderboard">
          <RefreshCw size={16} aria-hidden="true" /><span>Refresh</span>
        </button>
      </div>
      {error && <p role="status">{board ? 'Showing the last available scores.' : 'Leaderboard unavailable.'} Try refreshing in a moment.</p>}
      {!board && busy && <p role="status">Loading scores…</p>}
      {board && !leaders.length && <p role="status">No ranked fighters yet. Train or finish a match in the Academy or Tournament to earn points.</p>}
      {leaders.length > 0 && <StandingsTable title="leaderboard-title" rows={leaders.slice(0, 5)} {...tableProps} />}
      <div className="leaderboard-footer">
        {leaders.length > 0 && (
          <button type="button" className="secondary-button leaderboard-expand" aria-haspopup="dialog"
            onClick={() => setExpanded(true)}>
            <ListOrdered size={18} aria-hidden="true" /> Show top {leaderboardSize}
          </button>
        )}
        {weights && <ScoringGuide weights={weights} limit={limit} />}
        {token && <p>Choose what to share in Account → Username &amp; leaderboard.</p>}
      </div>
      {expanded && <LeaderboardDialog rows={leaders.slice(0, leaderboardSize)} limit={limit} {...tableProps} onClose={() => setExpanded(false)} />}
      {detail?.profile && <FighterProfileDialog row={current} onClose={() => setDetail(null)}
        rank={<CurrentRank belt={current.belt} stripes={current.stripes} />}
        score={<ScoreButton row={current} inline onSelect={() => setDetail({ ...detail, score: true })} />} />}
      {detail?.score && <ScoreBreakdown row={current} weights={weights}
        onClose={() => setDetail(detail.profile ? { ...detail, score: false } : null)} />}
    </section>
  );
}

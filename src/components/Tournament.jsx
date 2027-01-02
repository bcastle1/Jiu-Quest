import { memo, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronRight, Clock3, Flag, Gamepad2, LogIn, Maximize2, Minimize2, RefreshCw, Swords, Trophy, UsersRound } from 'lucide-react';
import { allMoves, beltLabels } from '../data/curriculum.js';
import { formatWinRate } from '../matchRecord.js';
import { needsControlPose, rotoEdgeFirst } from '../data/rotoEdge.js';
import { createArenaState, getArenaPositionLabel, getPositionForSide } from '../arena/outcome.js';
import { exchangePoses } from '../arena/continuity.js';
import { consecutiveAttempts, isPositionHold, repeatLimitReached } from '../arena/attempts.js';
import { defendPosition, strikeBonusHint } from '../arena/positionActions.js';
import { resolveArenaClipPlayback } from '../unreal/techniqueIds.js';
import { arenaStrikeClip, usesIllustrations } from '../unreal/gameplayClips.js';
import { AthleteScore } from './CombatArenaView.jsx';
import CurrentRank from './CurrentRank.jsx';
import FighterFace from './FighterFace.jsx';
import { TechniqueStep } from './TechniqueText.js';
import GrapplingSnapshotStage from './GrapplingSnapshotStage.jsx';
import GrapplingStage from './GrapplingStage.jsx';
import UnrealAthlete from './UnrealAthlete.jsx';
import InteractiveLobby from './InteractiveLobby.jsx';
import './Tournament.css';

const signedPoints = new Intl.NumberFormat('en-US', { signDisplay: 'exceptZero' }).format;
const pointChange = value => `${signedPoints(value)} leaderboard ${Math.abs(value) === 1 ? 'point' : 'points'}`;
const seatLabels = { waiting: 'Available', open: 'Open match', playing: 'Playing' };

function Points({ points, penaltiesEnabled = true }) {
  return (
    <div className="tournament-points">
      <span><Trophy size={16} aria-hidden="true" />Leaderboard points</span>
      <span>Win <strong>{signedPoints(points.win)}</strong></span>
      <span>Loss <strong>{signedPoints(points.loss)}</strong></span>
      {penaltiesEnabled && <span className="tournament-penalty">Forfeit or disconnect <strong>{signedPoints(-points.loss)}</strong></span>}
    </div>
  );
}

function TournamentRecord({ wins, losses }) {
  if (![wins, losses].every(value => Number.isSafeInteger(value) && value >= 0)) return null;
  const won = wins.toLocaleString('en-US');
  const lost = losses.toLocaleString('en-US');
  const rate = formatWinRate({ wins, losses });
  const rateLabel = wins || losses ? `${rate} win rate` : 'no matches';
  const label = `Tournament record, ${won} ${wins === 1 ? 'win' : 'wins'}, ${lost} ${losses === 1 ? 'loss' : 'losses'}, ${rateLabel}`;
  return (
    <span className="tournament-record" role="img" aria-label={label} title={label}>
      <span>{won} W</span>{' '}<span>{lost} L</span>
      <span className="tournament-win-rate">{rate}</span>
    </span>
  );
}

function Lobby({ account, fighter, beltStatus, tournament, onLogin, explore }) {
  const { data, busy, run, refresh, seconds, points } = tournament;
  const players = data?.lobby ?? [];
  const mine = players.find(player => player.seat === data.seat);
  const open = mine?.status === 'open';
  const switched = mine?.selected === false;
  const openCount = players.filter(player => player.status === 'open').length;
  const loggedIn = Boolean(account.token);
  const tip = !loggedIn ? 'Log in to play against another person using your saved fighter.'
    : !data?.seat ? 'Enter the lobby to join an open match or open one for everyone.'
    : switched ? 'You switched fighters. Leave the lobby and re-enter to use your new fighter.'
    : open ? 'Waiting for a challenger. Your match starts as soon as someone joins.'
    : 'Join an open match, or open your own for anyone in the lobby to join.';

  return (
    <section className="tournament-lobby" aria-labelledby={explore ? 'tournament-title' : 'tournament-roster-title'}>
      <div className="tournament-intro panel">
        {explore && <div className="tournament-banner">
          <div className="tournament-athlete" aria-hidden="true">
            <UnrealAthlete fighter={fighter} belt={beltStatus.belt} stripes={beltStatus.stripes} handsOnHips transparent />
          </div>
          <div className="tournament-bio">
            <span className="dashboard-kicker">Player vs player</span>
            <h1 id="tournament-title">JiuQuest <span>Tournament</span></h1>
            <bdi>{fighter.name}</bdi>
            <small>{beltLabels[beltStatus.belt]}{beltStatus.stripes > 0 && ` · ${beltStatus.stripes} ${beltStatus.stripes === 1 ? 'stripe' : 'stripes'}`}</small>
          </div>
        </div>}
        <div className="tournament-entry">
          <p role="status">{tip}</p>
          <div className="tournament-entry-buttons">
            {!loggedIn ? <button type="button" className="primary-button" onClick={onLogin}><LogIn size={17} />Log in</button>
              : !data?.seat ? <button type="button" className="primary-button" disabled={busy || !data} onClick={() => run('enter')}>
                <UsersRound size={18} />Enter lobby
              </button>
              : <>
                <button type="button" className={open ? 'secondary-button' : 'primary-button'} disabled={busy || (switched && !open)}
                  onClick={() => run(open ? 'cancel' : 'open')}>
                  <Swords size={18} />{open ? 'Cancel request' : 'Open match'}
                </button>
                <button type="button" className="ghost-button" disabled={busy} onClick={() => run('leave')}>Leave lobby</button>
              </>}
          </div>
        </div>
        <Points points={points} />
      </div>

      <section className="panel tournament-roster" aria-labelledby="tournament-roster-title">
        <div className="section-heading">
          <div>
            <h2 id="tournament-roster-title">Tournament lobby</h2>
            {loggedIn && <p aria-live="polite">{data ? `${players.length} online · ${openCount} open ${openCount === 1 ? 'match' : 'matches'}` : 'Checking the lobby…'}</p>}
          </div>
          {loggedIn && <button type="button" className="icon-button" aria-label="Refresh lobby" disabled={busy} onClick={() => refresh()}>
            <RefreshCw size={17} />
          </button>}
        </div>
        {explore && <button type="button" className="walk-in" aria-label="Interactive lobby" onClick={explore}>
          <Gamepad2 size={28} aria-hidden="true" />
          <span>Interactive lobby<small>Explore the hall with your fighter</small></span>
          <ChevronRight size={23} aria-hidden="true" />
        </button>}
        {!loggedIn ? <div className="tournament-empty">
          <Swords size={34} aria-hidden="true" />
          <h3>Challenge a live opponent</h3>
          <p>Log in to see available players, open a match or join one. The match starts when two players pair up.</p>
        </div> : data && !players.length && <div className="tournament-empty">
          <UsersRound size={34} aria-hidden="true" />
          <h3>No players in the lobby yet</h3>
          <p>Open the first match to let others join you.</p>
        </div>}
        <ul aria-label="Players in the lobby">
          {players.map(player => {
            const you = player.seat === data.seat;
            const available = player.status === 'open' && !you && loggedIn && data.seat && !switched;
            const name = player.name || player.character;
            return (
              <li key={player.seat} className="tournament-seat" data-status={player.status}>
                <span className="tournament-seat-portrait">
                  <FighterFace key={JSON.stringify(player.portrait)} portrait={player.portrait} />
                </span>
                <span className="tournament-seat-info">
                  <span className="tournament-seat-name">
                    <span><bdi>{name}</bdi>{you && <strong> You</strong>}</span>
                    <TournamentRecord wins={player.wins} losses={player.losses} />
                  </span>
                  {player.character && player.character !== name && <small><bdi>{player.character}</bdi></small>}
                  {player.belt && Number.isSafeInteger(player.score) && (
                    <span className="tournament-seat-skill">
                      <CurrentRank belt={player.belt} stripes={player.stripes} compact />
                      <span>{player.score.toLocaleString('en-US')} skill {Math.abs(player.score) === 1 ? 'point' : 'points'}</span>
                    </span>
                  )}
                </span>
                {available ? <button type="button" className="secondary-button" disabled={busy}
                  aria-label={`Join match with ${name}`} onClick={() => run('join', { seat: player.seat })}>
                  <Swords size={16} />Join match
                </button> : <span className="tournament-seat-status">{seatLabels[player.status]}</span>}
              </li>
            );
          })}
        </ul>
      </section>

      {explore && <section className="panel tournament-rules" aria-label="Match rules">
        <div><Clock3 size={19} aria-hidden="true" /><h3>{seconds}s per exchange</h3>
          <p>Both players share the same timer. Position moves submit immediately. Defend Position can hold your spot, but a fourth attempt in a row loses the exchange.</p></div>
        <div><Swords size={19} aria-hidden="true" /><h3>Up to 10 exchanges</h3>
          <p>Win by submission or win more exchanges after 10. Missing two turns in a row ends the match without points.</p></div>
        <div><Trophy size={19} aria-hidden="true" /><h3>Match results</h3>
          <p>If you forfeit or leave an active match for more than two minutes, the match counts as a loss and you lose {points.loss.toLocaleString('en-US')} points.
            The player who stays earns all {points.win.toLocaleString('en-US')} points for the win. Draws earn no points.</p></div>
      </section>}
    </section>
  );
}

// The clock ticks faster than the match changes. Keep the Academy renderer
// and its captured frame stable between server updates.
const TournamentMat = memo(function TournamentMat({ match, review }) {
  const heldFrame = useRef(null);
  const { fighter, opponent, position, result } = match;
  const state = createArenaState(position);
  const move = result?.moveId && (allMoves.find(item => item.id === result.moveId) ?? { id: result.moveId, type: 'position' });
  const scene = result && {
    start: result.start, end: result.end, move, knockdown: result.knockdown,
    startedFrom: getPositionForSide(result.start, result.win ? 'fighter' : 'opponent'),
    actorIsPlayer: result.win, animationSucceeded: Boolean(move && move.type !== 'position' && typeof result.win === 'boolean'),
    finished: match.finished && move?.isSubmission,
  };
  if (scene) {
    Object.assign(scene, exchangePoses(null, scene));
    state.result = scene;
  }
  const clip = review && resolveArenaClipPlayback(scene);
  const standing = position === 'standing' && (!clip || isPositionHold(move?.id));
  return (
    <div className="mat-window cinematic-mode">
      <GrapplingStage idleStanding={standing} illustrated fighter={fighter} fighterBelt={fighter} opponent={opponent}
        clipMoveId={clip?.clipMoveId ?? null} clipPerformerSide={clip?.performerSide}
        trainingClip={clip ? arenaStrikeClip(scene, clip) : undefined}
        moveLabel={result?.name} signal={result?.round}
        continuity={scene && { heldFrame, openingPose: scene.openingPose, endPose: scene.endPose, pinCorrection: needsControlPose(move) }}
        fallback={<GrapplingSnapshotStage arenaPair={usesIllustrations()} heldFrame={heldFrame}
          state={state} fighter={fighter} fighterBelt={fighter} opponent={opponent} />} />
    </div>
  );
});

function shuffledOrder(steps) {
  const order = steps.map((_, index) => index);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (order.length > 1 && order.every((value, index) => value === index)) order.push(order.shift());
  return order;
}

function Techniques({ match, choose, busy }) {
  const { position, opponent, options, streak } = match;
  return (
    <aside className="panel move-command" aria-label="Technique selection">
      <div className="section-heading">
        <div>
          <h2 tabIndex={-1}>Choose a technique</h2>
          <p>{match.opponentSubmitted ? 'Opponent ready. Submit before time runs out.' : 'Order the steps and submit before time runs out.'}</p>
        </div>
        <Swords size={20} aria-hidden="true" />
      </div>
      <dl className="arena-roles" aria-label="Current positions">
        <div><dt>You</dt><dd>{getArenaPositionLabel(position)}</dd></div>
        <div><dt><bdi>{opponent.name}</bdi></dt><dd>{getArenaPositionLabel(position, 'opponent')}</dd></div>
      </dl>
      <div className="combat-moves">
        <div className="combat-group">
          {!options.length && <p className="arena-help">No techniques available from this position.</p>}
          {position === 'standing' && match.takedownVsStrikePercent != null && options.some(move => move.category === 'strike') && (
            <p className="arena-help">{strikeBonusHint(match.takedownVsStrikePercent)}</p>
          )}
          {rotoEdgeFirst(options).map(move => {
            const repeated = repeatLimitReached(streak, move.id);
            const defending = move.id === defendPosition.id;
            return (
              <button key={move.id} type="button" data-move-id={move.id} data-category={move.category}
                disabled={busy} onClick={() => choose(move)}>
                <span>{move.name}</span>
                {repeated ? <small className="arena-repeat-warning">{defending
                  ? '3/3 in a row. Defending again automatically loses this exchange.'
                  : '0% after three in a row. Choose another move.'}</small>
                  : defending ? <small>Immediate · {match.defenseScore != null && `${match.defenseScore}% score · `}{consecutiveAttempts(streak, move.id)}/3 in a row</small>
                  : <small>{move.isSubmission ? 'Submission' : move.category} · {move.type === 'position' ? 'Immediate' : `${move.steps.length} steps`}</small>}
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}

function Sequence({ selection, setSelection, submit, busy }) {
  const [announcement, setAnnouncement] = useState('');
  const { move, order } = selection;
  function shift(index, direction) {
    const target = index + direction;
    const updated = order.slice();
    [updated[index], updated[target]] = [updated[target], updated[index]];
    setSelection({ ...selection, order: updated });
    setAnnouncement(`Step ${index + 1} moved to position ${target + 1}.`);
  }
  return (
    <section className="panel sequence-panel" aria-label="Technique sequence">
      <div className="section-heading">
        <div><h2 tabIndex={-1}>{move.name}</h2><p>Use the arrows to put the steps in order.</p></div>
        <span className="sr-only" role="status">{announcement}</span>
      </div>
      <div className="order-stack" role="list" aria-label={`${move.name} step order`}>
        {order.map((step, index) => (
          <div key={step} className="order-card" role="listitem">
            <span aria-label={`Step ${index + 1}`}>{index + 1}</span>
            <p><TechniqueStep move={move} step={move.steps[step]} /></p>
            <div>
              <button type="button" aria-label={`Move step ${index + 1} up`} disabled={busy || !index}
                onClick={() => shift(index, -1)}><ArrowUp size={16} /></button>
              <button type="button" aria-label={`Move step ${index + 1} down`} disabled={busy || index === order.length - 1}
                onClick={() => shift(index, 1)}><ArrowDown size={16} /></button>
            </div>
          </div>
        ))}
      </div>
      <div className="sequence-actions">
        <button type="button" className="ghost-button" disabled={busy} onClick={() => setSelection(null)}>Change move</button>
        <button type="button" className="primary-button" disabled={busy} onClick={() => submit(move.id, order)}>
          <Check size={16} />Submit sequence
        </button>
      </div>
    </section>
  );
}

function reportText(match, phase) {
  const { result, finished, win, reason, earned, disconnected } = match;
  if (finished) {
    if (reason === 'forfeit' || disconnected) {
      const action = reason === 'forfeit' ? 'forfeited' : 'disconnected';
      if (match.penaltiesEnabled === false) return [win ? 'Your opponent forfeited' : 'You forfeited', 'No points awarded.'];
      if (win && earned > 0) return ['You won the match', `Your opponent ${action}. ${pointChange(earned)}.`];
      return earned < 0
        ? [`You ${action}`, `Loss recorded. ${pointChange(earned)}.`]
        : [`Your opponent ${action}`, 'Your score stays the same.'];
    }
    if (reason === 'abandoned') return ['Match ended', 'No points awarded.'];
    if (win === null) return ['Match drawn', 'Equal exchanges won. No points awarded.'];
    return [win ? 'You won the match' : 'You lost the match', pointChange(earned)];
  }
  if (phase === 'paused') {
    return match.away
      ? ['Reconnecting…', 'Stay on this page. The match resumes automatically when you reconnect.']
      : ['Waiting for your opponent', 'The match clock is paused. Play resumes automatically if your opponent returns before the countdown ends.'];
  }
  if (phase === 'ready') return ['Get ready', 'Choose a technique and submit before the clock runs out.'];
  if (phase === 'waiting') {
    return [match.submitted ? 'Move submitted' : 'Time’s up',
      match.submitted && !match.opponentSubmitted ? 'Waiting for your opponent…' : 'Resolving this exchange…'];
  }
  return [result.win === null ? 'Exchange tied' : result.win ? 'You won the exchange' : 'Opponent won the exchange',
    `Next exchange starts automatically from ${getArenaPositionLabel(match.position).toLowerCase()}.`];
}

function MatchReport({ match, phase, busy, run }) {
  const { result, finished, win, reason, opponent, earned } = match;
  const endedEarly = reason === 'forfeit' || reason === 'abandoned';
  const [title, detail] = reportText(match, phase);
  const finalOutcome = endedEarly ? (earned === 0 ? null : earned > 0) : win;
  const outcome = finished ? finalOutcome : phase === 'result' ? result.win : null;
  return (
    <aside className="panel tournament-report" aria-label="Match status">
      <div className={`arena-outcome ${outcome == null ? 'is-tie' : outcome ? 'success' : 'is-opponent'}`} role="status">
        <span>{title}</span>
        <p>{detail}</p>
      </div>
      {result && !endedEarly && (finished || phase === 'result') && (
        <div className="tournament-recap">
          <h3>Exchange {result.round}</h3>
          {result.takedownBonus > 0 && <p>Takedown vs. strike +{result.takedownBonus}% (max 100%).</p>}
          {result.defenseLimit && <p>{result.win === null
            ? 'Both players defended more than three times in a row. Neither wins the exchange.'
            : `${result.win ? 'Your opponent' : 'You'} defended more than three times in a row and automatically lost this exchange.`}</p>}
          {result.moveId === defendPosition.id && !result.defenseLimit && (
            <p>{result.win ? 'You held your position.' : 'Your opponent held position.'}</p>
          )}
          <dl>
            <div><dt>You</dt><dd>{result.yourMove || 'No move'} <strong>{result.yourRate}%</strong></dd></div>
            <div><dt><bdi>{opponent.name}</bdi></dt><dd>{result.opponentMove || 'No move'} <strong>{result.opponentRate}%</strong></dd></div>
          </dl>
        </div>
      )}
      {finished && <button type="button" className="primary-button" disabled={busy} onClick={() => run('dismiss')}>Return to lobby</button>}
    </aside>
  );
}

function Match({ match, tournament }) {
  const { now, run, busy } = tournament;
  const { fighter, opponent, round, startsAt, deadline, submitted, finished } = match;
  const [selection, setSelection] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const grid = useRef(null);
  const beforeStart = now < startsAt;
  const phase = finished ? 'finished' : match.paused ? 'paused' : beforeStart ? match.result ? 'result' : 'ready'
    : submitted || now >= deadline ? 'waiting' : selection?.round === round ? 'ordering' : 'selecting';
  const canPlay = phase === 'selecting' || phase === 'ordering';
  const timerEnd = match.paused ? match.disconnectAt : beforeStart ? startsAt : deadline;
  const remaining = Math.max(0, Math.ceil((timerEnd - now) / 1000));
  const timerText = match.paused
    ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
    : `${beforeStart ? 'Starts in ' : ''}${remaining}s`;
  const review = phase === 'result' || (finished && (match.reason === 'completed' || match.reason === 'draw'));
  // A match can start from a request far down the lobby list.
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }); }, []);
  useEffect(() => {
    setExpanded(phase === 'ordering' && window.matchMedia('(max-width: 760px) and (max-height: 765px)').matches);
    if (canPlay && document.activeElement === document.body) {
      grid.current?.querySelector('.section-heading h2')?.focus({ preventScroll: true });
    }
  }, [phase, round]);
  const submit = (moveId, order) => {
    if (canPlay && !busy) run('submit', { moveId, order });
  };
  const choose = move => {
    if (move.type === 'position') return submit(move.id, []);
    setSelection({ round, move, order: shuffledOrder(move.steps) });
  };
  const forfeit = () => {
    const loss = match.points.loss.toLocaleString('en-US');
    const win = match.points.win.toLocaleString('en-US');
    const warning = match.penaltiesEnabled === false
      ? 'Neither player’s score will change.'
      : `This counts as a loss. You’ll lose ${loss} leaderboard points. Your opponent will earn all ${win} points for the win.`;
    if (window.confirm(`Forfeit this match? ${warning}`)) run('leave');
  };
  const expandLabel = expanded ? 'Show match' : phase === 'ordering' ? 'Expand sequence' : 'Expand techniques';
  return <>
    <div className="arena-page-heading tournament-heading">
      <div>
        <h1>JiuQuest Tournament</h1>
        <p>{finished ? 'Match result' : `Exchange ${round} of 10`}</p>
      </div>
      {!finished && <span className="arena-match-tools">
        <span className="tournament-clock" data-urgent={(match.paused || !beforeStart) && remaining <= 5} role="timer"
          aria-label={match.paused ? 'Reconnect countdown' : undefined} aria-live="off">
          <Clock3 size={17} aria-hidden="true" />{timerText}
        </span>
        {canPlay && <button type="button" className="ghost-button arena-expand" aria-label={expandLabel} title={expandLabel}
          aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
        </button>}
        <button type="button" className="ghost-button" disabled={busy} onClick={forfeit} title="Forfeit match" aria-label="Forfeit match">
          <Flag size={16} />Forfeit match
        </button>
      </span>}
    </div>
    <section ref={grid} className="combat-grid tournament-match" data-phase={phase} data-expanded={expanded && canPlay}
      aria-label="Tournament match">
      <div className="panel arena-panel">
        <div className="arena-top" aria-label="Match scoreboard">
          <AthleteScore athlete={fighter} belt={fighter.belt} stripes={fighter.stripes} strikes={match.yourStrikes} />
          <div className="round-core">
            <span>{finished ? 'Match over' : `Exchange ${round}/10`}</span>
            <strong aria-label={`You won ${match.yourScore} exchanges. ${opponent.name} won ${match.opponentScore}.`}>
              {match.yourScore}<span aria-hidden="true"> : </span>{match.opponentScore}
            </strong>
            <small>Exchanges won</small>
          </div>
          <AthleteScore athlete={opponent} belt={opponent.belt} stripes={opponent.stripes} strikes={match.opponentStrikes} reverse />
        </div>
        <TournamentMat match={match} review={review} />
        <Points points={match.points} penaltiesEnabled={match.penaltiesEnabled} />
      </div>
      {phase === 'selecting' ? <Techniques key={round} match={match} choose={choose} busy={busy} />
        : phase === 'ordering' ? <Sequence selection={selection} setSelection={setSelection} submit={submit} busy={busy} />
        : <MatchReport match={match} phase={phase} run={run} busy={busy} />}
    </section>
  </>;
}

export default function Tournament(props) {
  const { data, error, refresh } = props.tournament;
  const match = data?.match;
  const [walking, setWalking] = useState(() => location.pathname === '/lobby/');
  function leaveHall() {
    if (location.pathname === '/lobby/') history.replaceState(history.state, '', '/#tournament');
    setWalking(false);
  }
  useEffect(() => {
    if (match && walking) leaveHall();
  }, [match, walking]);
  if (walking && !match) return (
    <InteractiveLobby fighter={props.fighter} rank={props.beltStatus} onBack={leaveHall} account={props.account}
      canNavigate={!props.tournament.busy && (!props.account.token || Boolean(data && !error))}
      online={data?.lobby.length} waiting={data?.lobby.some(row => row.seat === data.seat && row.status === 'open')}>
      {error && <div className="tournament-error" role="alert">{error}
        <button type="button" className="ghost-button" onClick={() => refresh()}>Retry</button>
      </div>}
      <Lobby {...props} onLogin={() => { leaveHall(); requestAnimationFrame(props.onLogin); }} />
    </InteractiveLobby>
  );
  return <>
    {error && <div className="tournament-error" role="alert">
      <span>{error}</span>
      <button type="button" className="ghost-button" onClick={() => refresh()}>Retry</button>
    </div>}
    {match ? <Match key={match.id} match={match} tournament={props.tournament} /> : <Lobby {...props} explore={() => setWalking(true)} />}
  </>;
}

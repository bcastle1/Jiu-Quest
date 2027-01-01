import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, Check, ChevronRight, History, Maximize2, Minimize2, Play, RotateCcw, Swords, Trophy, Volume2, VolumeX, X } from "lucide-react";
import { TechniqueStep } from './TechniqueText.js';
import { arenaModes, arenaModeLabels, defaultArenaMode, defaultArenaSeconds } from '../arenaModes.js';
import { previewArenaPoints } from '../arena/leaderboardPoints.js';
import { defaultLeaderboardWeights } from '../leaderboardWeights.js';
import { beltLabels } from "../data/curriculum.js";
import { needsControlPose, rotoEdgeFirst } from '../data/rotoEdge.js';
import { arenaEndFrom, createArenaState, getArenaPositionLabel, getPositionForSide } from "../arena/outcome.js";
import { arenaStrikeClip, gameplayClipViews, usesIllustrations } from '../unreal/gameplayClips.js';
import ArenaVictory from "./ArenaVictory.jsx";
import ArenaPointsDialog from './ArenaPointsDialog.jsx';
import GrapplingSnapshotStage from "./GrapplingSnapshotStage.jsx";
import GrapplingStage from "./GrapplingStage.jsx";
import StancePicker from "./StancePicker.jsx";
import UnrealAthlete from "./UnrealAthlete.jsx";
import { resolveArenaUnityPlayback } from "../unity/bridge.js";

import { MATCH_GREETING, findMatchMoment, matchResultMoment, prefersReducedMotion } from "../unreal/matchMoments.js";
import { findStance, stanceLoop } from "../unreal/stances.js";
import { resolveArenaClipPlayback } from "../unreal/techniqueIds.js";

const counters = {
  'guillotine-defense': 'Guillotine Choke',
  'haymaker-defense': 'Straight Punch',
};

const setupCues = {
  'rear-takedown': 'Get behind your opponent and take them down.',
  'standing-headlock-defense': 'Escape a standing headlock and move to mount.',
  'headlock-escape-2': 'Escape the headlock from underneath side control.',
  'rear-naked-choke': 'Take the back from mount and finish the choke.',
};

const kimuraLesson = { id: 'kimura-guard', name: 'Kimura Armlock' };
const guardLessons = {
  'guard-top': kimuraLesson,
  'guard-bottom': kimuraLesson,
  'open-guard-bottom': { id: 'hook-sweep', name: 'Hook Sweep' },
};

function requiredPosition(move, position) {
  if (move.starts.includes(position) && counters[move.id]) return `Requires ${counters[move.id]} from your opponent.`;
  const labels = [...new Set(move.starts.map(start => getArenaPositionLabel(start).toLowerCase()))];
  return `Requires ${labels.join(" or ")}.`;
}

// The visible name beside each portrait also identifies it to screen readers.
function AthleteScore({ athlete, belt, stripes = 0, strikes = 0, reverse = false }) {
  return (
    <div data-strikes-landed={strikes} className={reverse ? "fighter-card reverse has-portrait" : "fighter-card has-portrait"}>
      <span className="mini-portrait" aria-hidden="true">
        <UnrealAthlete fighter={athlete} belt={belt} stripes={stripes} />
      </span>
      <span>
        <strong>{athlete.name}</strong>
        <small>{beltLabels[belt] ?? belt}{stripes ? ` · ${stripes} stripe${stripes === 1 ? "" : "s"}` : ""}</small>
        <small className="strike-count" aria-label={`${athlete.name} landed ${strikes} of 3 strikes`}>Strikes {strikes}/3</small>
      </span>
    </div>
  );
}

const formatPoints = new Intl.NumberFormat('en-US', { signDisplay: 'always' }).format;

function PointsPreview({ fighter, opponent, mode, weights, challenge, nextMatch, onInspect }) {
  const { breakdowns, rank } = previewArenaPoints(weights, fighter, opponent, mode, challenge);
  const { difficulty } = breakdowns.win;
  return (
    <div className="arena-win-preview" id="arena-points" aria-live="polite" aria-atomic="true">
      <div className="arena-points-heading">
        <Trophy size={19} aria-hidden="true" />
        <div>
          <b>{nextMatch && 'Next match · '}Leaderboard points</b>
          <small>{difficulty == null ? 'Unrated' : `Difficulty ${difficulty}`} · {arenaModeLabels[mode]}</small>
        </div>
      </div>
      <div className="arena-points-pair">
        {['win', 'loss'].map(outcome => {
          const label = outcome === 'win' ? 'Win' : 'Loss';
          const points = formatPoints(breakdowns[outcome].total);
          return (
            <button type="button" key={outcome} aria-haspopup="dialog"
              aria-label={`${label} ${points} · Show points breakdown`}
              onClick={() => onInspect({ breakdown: breakdowns[outcome] })}>
              {label}
              <strong className={`arena-${outcome}-points`}>{points}</strong>
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {rank > 0 && <small className="arena-rank-points">Win includes {formatPoints(rank)} for promotion and any new stripes.</small>}
    </div>
  );
}

function SubmissionDetails({ submission }) {
  if (!submission) return null;
  return (
    <dl className="arena-submission">
      <div><dt>{submission.timeLabel}</dt><dd>{submission.time}</dd></div>
      <div><dt>Speed bonus</dt><dd>{submission.bonus}</dd></div>
      <div><dt>Your success rate</dt><dd>{submission.rate}</dd></div>
    </dl>
  );
}

export default function CombatArenaView({
  fighter,
  beltStatus,
  promotion,
  combat,
  setCombat,
  announcer,
  arenaMode = defaultArenaMode,
  arenaSeconds = defaultArenaSeconds,
  speedEnabled,
  leaderboardWeights = defaultLeaderboardWeights,
  onModeChange,
  npcs,
  unlockedMoves,
  fittingRoutes = [],
  canStartMatch,
  arenaTrainingMoves = [],
  chooseCombatMove,
  resolveCombatTurn,
  startCombat,
  notify,
  onTrain,
  onStanceChange,
  onOpponentChange,
}) {
  const [announcement, setAnnouncement] = useState("");
  const [pointsDialog, setPointsDialog] = useState(null);
  const historyRef = useRef(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const nextActionRef = useRef(null);
  const orderRef = useRef(null);
  const chooseRef = useRef(null);
  const matRef = useRef(null);
  const heldFrame = useRef(null);
  // The phase the focus effect below last saw. It begins empty, so a match
  // that is already waiting for a technique when this screen opens (the
  // Overview's Open Arena button starts one and opens the screen together)
  // is treated as a start. Focus that is on a control, such as the menu
  // button pressed to come back during a match, is still left alone.
  const lastPhaseRef = useRef(null);
  // Whether focus was on the stance loop's own controls (its Pause or camera
  // buttons) when Restart match was pressed: see the greeting's focus effect.
  const stanceFocusRef = useRef(false);
  const opponent = combat.npc;
  const position = getPositionForSide(combat, "fighter");
  const positionLabel = getArenaPositionLabel(combat);
  const fittingMoves = fittingRoutes.map(edge => edge.move);
  const defensiveSwitches = fittingMoves.filter(move => move.voluntary && move.category === 'defense');
  const techniques = fittingMoves.filter(move => !defensiveSwitches.includes(move));
  function moveHint(move) {
    const edge = fittingRoutes.find(route => route.move === move);
    const ending = arenaEndFrom(move, edge.from);
    if (move.isSubmission) return 'Submission · Win by tap' + (ending ? ' · ' + getArenaPositionLabel(edge.position) : '');
    if (move.category === 'strike' && position === 'standing') {
      if (combat.strikesLanded?.fighter === 2) return 'Next hit knocks them down';
      if (!ending) return 'Strike · Third hit knocks them down';
    }
    const action = edge.threat ? 'Against ' + edge.threat.name : move.category;
    const destination = edge.position === position ? 'Hold position' : getArenaPositionLabel(edge.position);
    return action + ' → ' + destination;
  }
  const selectedMove = fittingMoves.find((move) => move.id === combat.selectedMoveId);
  const unavailableMoves = unlockedMoves.filter(move => !fittingMoves.includes(move));
  const isOrdering = combat.active && combat.phase === "ordering";
  const canChoose = combat.active && combat.phase === "selecting";
  const lesson = guardLessons[position];
  const offerLesson = canChoose && lesson && arenaTrainingMoves.some(move =>
    move.id === lesson.id && move.starts.includes(position) && !unlockedMoves.includes(move));
  const pendingVideo = arenaTrainingMoves.find(move => move.starts.includes(position)
    && fighter.progress?.[move.id] >= 5 && !unlockedMoves.includes(move));
  const isFinished = combat.phase === "finished" || combat.result?.finished === true;
  const canStart = !combat.active || isFinished;
  // On a no-tap result the defender can have the lower score.
  const playerSucceeded = combat.result?.defense?.defenderIsPlayer ?? combat.result?.playerWins;
  const tied = combat.result?.outcome === 'tie';
  const canSetMode = canStart || (canChoose && combat.round === 1);
  const nextStep = !unlockedMoves.length && !combat.active
    ? (arenaTrainingMoves.length ? "Complete 5 clean reps and watch the full video in Training to unlock a technique." : "No unlocked techniques are available. Check Arena availability in Admin.")
    : canStart ? "Start your match, then choose a move for the current position."
    : isOrdering ? "Arrange the selected technique below, then execute."
    : combat.phase === "result" ? "Prepare your next action to continue from the settled position."
    : `Select your response from ${positionLabel.toLowerCase()}.`;
  const selectedOrder = combat.order ?? [];
  // Both renderers must start from the winning athlete's actual position.
  const clipPlayback = resolveArenaClipPlayback(combat.result);
  const unityPlayback = clipPlayback ? resolveArenaUnityPlayback(combat.result) : null;
  const settledPosition = combat.result && (canChoose || isOrdering) ? positionLabel : null;
  const pinCorrection = !combat.result?.knockdown && needsControlPose(combat.result?.move);
  const needsPinSnapshot = settledPosition && pinCorrection;
  const idleStanding = combat.position === 'standing' && (!combat.result || tied
    || combat.result.move?.id === 'arena-stand-up' || Boolean(settledPosition && (combat.result.move?.arenaEnd || combat.result.move?.category === 'strike')));
  // A match that starts on the feet asks for the greeting (startCombat in
  // src/App.jsx). It plays in the stance loop's place, once, and only there.
  const greeting = combat.greeting === true && idleStanding;
  // Watch a successful submission through its real end, including any pauses.
  // A move without a film can go straight to the winner.
  const resultMoment = isFinished ? matchResultMoment(combat.result) : null;
  const personalVictory = Boolean(resultMoment && typeof combat.result.winnerName === "string" && combat.result.outcome === "submission" && usesIllustrations());
  const resultSignal = resultMoment && (personalVictory || findMatchMoment(resultMoment)) ? combat.result.animationSignal ?? null : null;
  const watchFinish = personalVictory && !prefersReducedMotion() && clipPlayback
    && gameplayClipViews(clipPlayback.clipMoveId, clipPlayback.performerSide).length > 0;
  // Returning to a completed result should hold the salute without making
  // another announcement. The player can still replay it on demand.
  const [reviewedSignal, setReviewedSignal] = useState(combat.resultView?.signal);
  // The picture the finished match is showing: "result" (its match moment),
  // "exchange" (the final exchange) or "none" (the moment could not be shown,
  // so there is nothing to choose). It is kept with the match, for the one
  // result named by `signal` (combat.resultView, never saved), and not with
  // this screen: after a visit to Training the picture the player chose is
  // still the one that shows. Until it is kept, the match shows the picture it
  // opens on.
  const openingView = (personalVictory ? watchFinish : prefersReducedMotion()) ? "exchange" : "result";
  const resultView = combat.resultView?.signal === resultSignal ? combat.resultView.view : openingView;
  const resultChoice = resultSignal !== null && resultView !== "none";
  // The match moment the stage is asked for now, if any.
  const momentId = greeting ? MATCH_GREETING : resultChoice && resultView === "result" ? resultMoment : null;
  // What to say when the clip cannot show a stance yet. Null when it can.
  const stanceNoteFor = (stance) => (stanceLoop(stance, opponent.stance).exact
    ? null
    : `The ${findStance(stance).label} animation is not ready yet, so standing animations start from the standard wrestling stance for now. Your choice is saved.`);

  const announce = (message, tone = "info") => {
    setAnnouncement(message);
    notify?.(message, tone);
  };

  const endGreeting = () => setCombat((current) => (current.greeting ? { ...current, greeting: false } : current));

  // Keeps the picture of the finished match with the match, while that result
  // is still the one on screen. `opening` keeps it only if none is kept yet.
  const keepResultView = (view, opening = false) => setCombat((current) => (
    current.result?.animationSignal === resultSignal && !(opening && current.resultView?.signal === resultSignal)
      ? { ...current, resultView: { signal: resultSignal, view } }
      : current
  ));

  // The picture a finished match opens on is settled once, when its result
  // first shows here, so it does not change under the player afterwards.
  useEffect(() => {
    if (resultSignal === null || combat.resultView?.signal === resultSignal) return;
    // Leave the first playback pending. An explicit choice or the end of
    // the film settles it, so reviewing the exchange never redirects again.
    if (!watchFinish) keepResultView(openingView, true);
  }, [resultSignal]);

  const showVictory = personalVictory && resultChoice && resultView === "result";
  const target = beltLabels[beltStatus.target];
  let matchGoal = "Win by submission. Each exchange starts where the last one ended.";
  if (beltStatus.ready) {
    matchGoal = combat.active && combat.challenge
      ? `Win this match to earn your ${target}.`
      : `Start a new match and beat a ${target} or higher to earn your ${target}.`;
  }
  const finishPlayback = watchFinish && combat.resultView?.signal !== resultSignal
    ? () => keepResultView("result", true) : undefined;

  // The stage says when a match moment is over or cannot be shown.
  const momentDone = (id) => {
    if (id === MATCH_GREETING) {
      // The greeting's Skip button leaves with it. Focus that was on it goes
      // to the technique heading, where starting a match puts it. Focus
      // anywhere else stays where it is, also on the stance loop's own
      // controls when there was no greeting to show.
      const greetingStage = matRef.current?.querySelector('.unreal-clip-stage[data-kind="moment"]');
      if (greetingStage?.contains(document.activeElement)) chooseRef.current?.focus({ preventScroll: true });
      endGreeting();
    } else if (id === resultMoment) {
      // Nothing to choose between: the final exchange shows, as it did before.
      keepResultView("none");
    }
  };

  const showResultView = (view) => {
    if (resultView === view) return;
    if (showVictory) setReviewedSignal(resultSignal);
    keepResultView(view);
    // The pressed button shows the choice. This says it once, spoken only.
    setAnnouncement(view === "result" ? "Showing the match result." : "Showing the final exchange.");
  };

  useEffect(() => {
    const previousPhase = lastPhaseRef.current;
    lastPhaseRef.current = combat.phase;
    if (combat.phase !== 'selecting' && combat.phase !== 'ordering') setExpanded(false);
    setSetupOpen(false);
    if (combat.phase === "result") nextActionRef.current?.focus({ preventScroll: true });
    if (combat.phase === "ordering") {
      // Make space for the timed list on short phones. Show match restores the picture.
      if (window.matchMedia('(max-width: 760px) and (max-height: 765px)').matches) setExpanded(true);
      orderRef.current?.focus({ preventScroll: true });
    }
    // Starting a match or preparing the next action takes away the button that
    // was pressed, and the browser then leaves focus on the page itself. Put it
    // on the technique heading, so the next Tab reaches the first technique.
    // Focus that is still on a control (Restart match, or wherever the player
    // has clicked since) stays where it is, and the page is not scrolled.
    if (combat.phase === "selecting" && previousPhase !== "selecting") {
      const focused = document.activeElement;
      if (!focused || focused === document.body) chooseRef.current?.focus({ preventScroll: true });
    }
  }, [combat.phase]);

  // Restart match while a technique is being chosen keeps the phase, so the
  // effect above does not run. A restart on the feet greets, and the greeting
  // takes the stance loop's place, the loop's own buttons with it. Focus that
  // was on one of them (a browser that does not focus a button it clicks, such
  // as Safari, leaves it there) would drop to the page: it goes to the technique
  // heading instead, where a start puts it. Focus anywhere else stays where it
  // is, and so does focus on a loop that stays because there is no greeting.
  useEffect(() => {
    const lost = stanceFocusRef.current;
    stanceFocusRef.current = false;
    const focused = document.activeElement;
    if (greeting && lost && (!focused || focused === document.body)) chooseRef.current?.focus({ preventScroll: true });
  }, [greeting]);

  // The result still shows the original opponent. A new match uses the
  // latest published version or the first available replacement.
  const nextOpponent = npcs.find(npc => npc.id === opponent.id) ?? npcs[0];
  const begin = () => {
    startCombat(nextOpponent);
    announce(`Match started against ${nextOpponent.name} from Standing. Choose your first technique.`, "success");
  };

  const changeOpponent = (event) => {
    const nextNpc = npcs.find((npc) => npc.id === event.target.value);
    if (!nextNpc) return;
    onOpponentChange?.(nextNpc.id);
    setCombat((current) => ({
      ...current,
      ...createArenaState("standing"),
      npc: nextNpc,
      active: false,
      phase: "idle",
      round: 1,
      selectedMoveId: null,
      order: [],
      secondsLeft: 0,
      orderDeadline: null,
      orderDurationMs: 0,
      strikesLanded: { fighter: 0, opponent: 0 },
      playerExchanges: 0,
      npcExchanges: 0,
      result: null,
      greeting: false,
      resultView: null,
      log: [`${nextNpc.name} selected. Press START to begin.`],
    }));
    announce(`${nextNpc.name} selected. Ready for a new match.`);
  };

  const prepareNextAction = () => {
    const message = `Ready for exchange ${combat.round}. Choose a technique from ${positionLabel.toLowerCase()}.`;
    setCombat(current => current.active && current.phase === "result" ? {
      ...current,
      phase: "selecting",
      log: [message, ...current.log].slice(0, 8),
    } : current);
    announce(message);
  };

  const restart = () => {
    if (combat.active && !window.confirm("Restart this match? Current exchange scores will be reset.")) {
      announce("Restart cancelled. Your current match is unchanged.");
      return;
    }
    // Whether focus is on the stance loop's own controls, which a greeting would take away.
    stanceFocusRef.current = Boolean(matRef.current?.querySelector('.unreal-clip-stage[data-kind="stance"]')?.contains(document.activeElement));
    startCombat(nextOpponent);
    announce(`Match restarted against ${nextOpponent.name} from Standing.`, "success");
  };

  const moveStep = (index, direction) => {
    const target = index + direction;
    if (!isOrdering || performance.now() >= combat.orderDeadline || target < 0 || target >= selectedOrder.length) return;
    setCombat((current) => {
      if (current.phase !== "ordering" || !current.active) return current;
      const order = [...current.order];
      const [step] = order.splice(index, 1);
      order.splice(target, 0, step);
      return { ...current, order };
    });
    setAnnouncement(`Step ${index + 1} moved to position ${target + 1}.`);
  };

  const renderTechnique = (move, available) => (
    <button
      type="button"
      key={move.id}
      className={`${combat.selectedMoveId === move.id ? "selected" : ""} ${available ? "" : "unavailable"}`.trim()}
      disabled={!available || !canChoose}
      aria-pressed={combat.selectedMoveId === move.id}
      data-category={move.category}
      data-move-id={move.id}
      onClick={() => {
        chooseCombatMove(move);
        if (move.type === 'position') return;
        setAnnouncement(`${move.name} selected. You have ${arenaSeconds[arenaMode]} seconds to order ${move.steps.length} steps.`);
      }}
    >
      <span>{move.name}</span>
      {available && move.scenario && canChoose && !arenaEndFrom(move, position) && (!move.lessonStarts || move.lessonStarts.includes(position)) && (
        <em className="arena-cue">{move.arenaSetupFrom === position ? setupCues[move.id] : move.scenario}</em>
      )}
      <small>{available
        ? [moveHint(move), move.voluntary ? 'Immediate' : move.type === 'position' ? 'Arena basic' : move.steps.length + ' steps'].join(' · ')
        : requiredPosition(move, position)}</small>
    </button>
  );

  const showLog = combat.active || isFinished;
  const expandLabel = expanded ? 'Show match' : isOrdering ? 'Expand sequence' : 'Expand techniques';
  const history = (
    <div className="combat-log" role="log" aria-label="Exchange history" aria-live="polite" aria-relevant="additions">
      <h3>Exchange history</h3>
      {(combat.log ?? []).map((line, index) => <p key={`${line}-${index}`}>{line}</p>)}
      {!combat.log?.length && <p className="combat-log-empty">No exchanges yet.</p>}
    </div>
  );

  return (
    <>
      {isFinished && (!watchFinish || combat.resultView?.signal === resultSignal) && promotion}
      {pointsDialog && (
        <ArenaPointsDialog {...pointsDialog} secondsLeft={isOrdering ? combat.secondsLeft : null}
          onClose={() => setPointsDialog(null)} />
      )}
      {showLog && <div className="sr-only">{history}</div>}
      {showLog && !isOrdering && (
        <dialog className="arena-history panel" ref={historyRef} aria-label="Exchange history" onClick={event => {
          if (event.target === event.currentTarget) historyRef.current.close();
        }}>
          <button type="button" className="ghost-button" aria-label="Close history" onClick={() => historyRef.current.close()}><X size={18} /></button>
          <h3>Exchange history</h3>
          <ol>{combat.log?.map((line, index) => <li key={`${line}-${index}`}>{line}</li>)}</ol>
        </dialog>
      )}
      <div className="arena-page-heading">
        <div>
          <h1>Grappling arena</h1>
          <p className={beltStatus.ready ? 'promotion-goal' : undefined}>{matchGoal}</p>
          {canChoose && (
            <button type="button" className="ghost-button arena-settings" aria-expanded={setupOpen}
              onClick={() => { setSetupOpen(value => !value); setExpanded(false); }}>
              {setupOpen ? 'Show moves' : 'Match setup'}
            </button>
          )}
        </div>
        <span className="arena-match-tools">
          {(canChoose || isOrdering) && (
            <button type="button" className="ghost-button arena-expand" aria-label={expandLabel} title={expandLabel}
              aria-pressed={expanded} onClick={() => { setExpanded(value => !value); setSetupOpen(false); }}>
              {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          )}
          {showLog && !isOrdering && (
            <button type="button" className="ghost-button" aria-label="Exchange history" title="Exchange history"
              aria-haspopup="dialog" onClick={() => historyRef.current.showModal()}>
              <History size={17} />History
            </button>
          )}
          {!showVictory && announcer && (
            <button type="button" className="ghost-button" aria-label="Match announcer"
              aria-pressed={announcer.enabled && !announcer.retry}
              title={announcer.retry ? "Play match announcement" : announcer.enabled ? "Mute match announcer" : "Enable match announcer"}
              onClick={announcer.retry ?? (() => announcer.setEnabled(!announcer.enabled))}>
              {announcer.enabled && !announcer.retry ? <Volume2 size={17} /> : <VolumeX size={17} />}Announcer
            </button>
          )}
          <button type="button" className="ghost-button" title="Restart match" disabled={!canStartMatch} onClick={restart}>
            <RotateCcw size={16} />Restart match
          </button>
        </span>
      </div>

      <section className="combat-grid" aria-label="Grappling match" data-phase={isFinished ? "finished" : combat.phase} data-expanded={expanded} data-setup={setupOpen}>
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>

        <div className="panel arena-panel">
          <div className="arena-top" aria-label="Match scoreboard">
            <AthleteScore athlete={fighter} strikes={combat.strikesLanded?.fighter} belt={beltStatus.belt} stripes={beltStatus.stripes} />
            <div className="round-core">
              <span>{isFinished ? "Match over" : `Exchange ${combat.round}`}</span>
              <strong key={`${combat.playerExchanges ?? 0}-${combat.npcExchanges ?? 0}`} aria-label={`${fighter.name}: ${combat.playerExchanges ?? 0} exchanges. ${opponent.name}: ${combat.npcExchanges ?? 0} exchanges.`}>
                {combat.playerExchanges ?? 0}<span aria-hidden="true"> : </span>{combat.npcExchanges ?? 0}
              </strong>
              <small>Exchanges won</small>
            </div>
            <AthleteScore athlete={opponent} strikes={combat.strikesLanded?.opponent} belt={opponent.belt} stripes={opponent.stripes} reverse />
          </div>

          <div ref={matRef} className={`mat-window cinematic-mode ${combat.result ? "result-mode" : ""}`}>
            {resultChoice && (
              <header className="mat-window-header">
                <div className="segmented mat-view-toggle" role="group" aria-label="Match picture">
                  {[["result", "Match result"], ["exchange", "Final exchange"]].map(([view, label]) => (
                    <button key={view} type="button" className={resultView === view ? "active" : undefined} aria-pressed={resultView === view} onClick={() => showResultView(view)}>{label}</button>
                  ))}
                </div>
              </header>
            )}
            {showVictory ? (
              <ArenaVictory
                key={resultSignal}
                voice={announcer?.enabled}
                onVoiceChange={announcer?.setEnabled}
                athlete={combat.result.matchPlayerWins ? fighter : opponent}
                belt={combat.result.matchPlayerWins ? beltStatus.belt : opponent.belt}
                stripes={combat.result.matchPlayerWins ? beltStatus.stripes : opponent.stripes}
                side={combat.result.matchPlayerWins ? "fighter" : "opponent"}
                name={combat.result.winnerName}
                technique={combat.result.winningTechniqueName}
                moveId={combat.result.move?.id}
                autoPlay={!combat.awards && reviewedSignal !== resultSignal && !prefersReducedMotion()}
              />
            ) : (
              <GrapplingStage
                idleStanding={idleStanding}
                moveId={unityPlayback?.moveId}
                performerSide={unityPlayback?.performerSide}
                clipMoveId={clipPlayback && !needsPinSnapshot ? clipPlayback.clipMoveId : null}
                clipPerformerSide={clipPlayback?.performerSide}
                trainingClip={arenaStrikeClip(combat.result, clipPlayback)}
                moveLabel={combat.result?.techniqueName}
                signal={combat.result?.animationSignal}
                momentId={momentId}
                onMomentDone={momentDone}
                continuity={combat.result && { heldFrame, openingPose: combat.result.openingPose, endPose: combat.result.endPose, pinCorrection, onFinish: finishPlayback }}
                fighter={fighter}
                fighterBelt={beltStatus}
                opponent={opponent}
                unavailableReason={!combat.result ? 'The settled position is shown until a supported exchange succeeds.' : 'This exchange has no matching successful Unity animation yet.'}
                settledPosition={settledPosition}
                illustrated={Boolean(settledPosition) || usesIllustrations()}
                fallback={<GrapplingSnapshotStage heldFrame={heldFrame} arenaPair={(combat.active || isFinished) && usesIllustrations()} standingCast={idleStanding} state={combat} fighter={fighter} fighterBelt={beltStatus} opponent={opponent} result={isOrdering ? null : combat.result} onReplay={() => announce(`Reviewing the settled position: ${positionLabel.toLowerCase()}.`)} />}
              />
            )}
          </div>

          {idleStanding && onStanceChange && (
            <StancePicker
              value={fighter.stance}
              rank={beltStatus}
              note={stanceNoteFor(fighter.stance)}
              onChange={(stance) => {
                onStanceChange(stance);
                // The new stance is what the player asked to see: a greeting
                // that is still playing gives way to it.
                endGreeting();
                // The picker itself shows the new choice. A pop-up message
                // would cover it on a phone, so this is spoken only, once,
                // with the note when there is one.
                setAnnouncement([`${findStance(stance).label} selected as your starting stance.`, stanceNoteFor(stance)].filter(Boolean).join(' '));
              }}
            />
          )}

          {combat.result && !isOrdering && (
            <div
              className={`arena-outcome ${tied ? "is-tie" : playerSucceeded ? "success" : "is-opponent"}`}
              role="status"
              aria-live="polite"
              aria-atomic="true"
              aria-label={isFinished ? "Match result" : "Settled exchange"}
              data-fighter-move={combat.result.fighterMoveId}
              data-opponent-move={combat.result.opponentMoveId}
              data-start-position={combat.result.start?.position}
              data-end-position={combat.result.end?.position}
              data-finished={isFinished ? "true" : undefined}
            >
              <span>{isFinished && <Trophy size={16} aria-hidden="true" />} {combat.result.headline}</span>
              <small>{combat.result.line}</small>
              <SubmissionDetails submission={combat.result.submission} />
              <small>Current position: {positionLabel.toLowerCase()}.</small>
              {isFinished && combat.earnedBreakdown && (
                <button type="button" className="arena-earned-points" aria-haspopup="dialog"
                  onClick={() => setPointsDialog({ breakdown: combat.earnedBreakdown, earned: true })}>
                  {formatPoints(combat.earnedBreakdown.total)} leaderboard {combat.earnedBreakdown.total === 1 ? 'point' : 'points'} earned
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          <PointsPreview fighter={fighter} opponent={canStart ? nextOpponent : opponent}
            mode={arenaMode} weights={leaderboardWeights} nextMatch={isFinished} onInspect={setPointsDialog}
            challenge={canStart ? undefined : combat.challenge ?? null} />
          <div className="combat-actions">
            {canStart ? (
              <>
                <label className="arena-opponent-label" htmlFor="arena-opponent">OPPONENT</label>
                <select id="arena-opponent" aria-label="Choose opponent" aria-describedby="arena-points" value={nextOpponent.id} onChange={changeOpponent}>
                  {npcs.map((npc) => <option key={npc.id} value={npc.id}>{npc.name} · {beltLabels[npc.belt] ?? npc.belt}</option>)}
                </select>
                <button type="button" className="primary-button" disabled={!canStartMatch} onClick={begin}><Play size={15} />START</button>
              </>
            ) : isOrdering ? (
              <>
                <button type="button" className="primary-button" onClick={resolveCombatTurn} disabled={!selectedMove}><Check size={16} />Execute Technique</button>
                <span className="clock-pill" role="timer" aria-live="off">{combat.secondsLeft}s remaining</span>
              </>
            ) : combat.phase === "result" ? (
              <button type="button" ref={nextActionRef} className="primary-button" onClick={prepareNextAction}><Play size={16} />Prepare Next Action</button>
            ) : (
              <span className="clock-pill">Choose a technique for {positionLabel.toLowerCase()}.</span>
            )}
          </div>
        </div>

        <aside className="panel move-command" aria-label="Technique selection">
          <div className="arena-mode">
            {canSetMode ? (
              <>
                <h2>Arena mode</h2>
                <div className="segmented arena-mode-options" role="group" aria-label="Arena mode">
                  {arenaModes.map(mode => (
                    <button key={mode} type="button" className={mode === arenaMode ? "active" : undefined}
                      aria-pressed={mode === arenaMode} onClick={() => onModeChange(mode)}>
                      {arenaModeLabels[mode]} <span>{arenaSeconds[mode]}s</span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p>{arenaModeLabels[arenaMode]} mode{!isOrdering && ` · ${arenaSeconds[arenaMode]}s per technique`}</p>
            )}
          </div>
          <div className="section-heading" ref={chooseRef} tabIndex={-1}>
            <div>
              <h2>Choose a technique</h2>
              <p>{nextStep}</p>
            </div>
            <Swords size={22} />
          </div>
          {combat.active && (
            <dl className="arena-roles" aria-label="Current positions">
              <div><dt>You</dt><dd>{positionLabel}</dd></div>
              <div><dt>{opponent.name}</dt><dd>{getArenaPositionLabel(combat, "opponent")}</dd></div>
            </dl>
          )}
          <div className="combat-moves" key={combat.round + position}>
            <div className="combat-group">
              <h3>Available from this position · {techniques.length}</h3>
              {position === 'standing' && techniques.some(move => move.category === 'strike') && (
                <p className="arena-help">A takedown against a strike gets a 50% bonus, up to 100%.</p>
              )}
              {rotoEdgeFirst(techniques).map((move) => renderTechnique(move, true))}
              {techniques.some(move => move.type === 'position' && !move.voluntary) && (
                <p className="arena-help">An Arena basic plays immediately when you choose it.</p>
              )}
              {!fittingMoves.length && unlockedMoves.length > 0 && <p className="arena-help">{combat.active
                ? "Train a technique for this position to continue."
                : "Unlock a standing technique in Training to start a match."}</p>}
            </div>
            {defensiveSwitches.length > 0 && (
              <div className="combat-group">
                <h3>Defensive position changes</h3>
                <p className="arena-help">Spend one exchange to switch positions. These moves have a higher chance of success and can interrupt a submission.</p>
                {defensiveSwitches.map(move => renderTechnique(move, true))}
              </div>
            )}
            {unavailableMoves.length > 0 && <details className="unavailable-techniques">
              <summary>Other positions · {unavailableMoves.length}</summary>
              <div className="combat-group">{rotoEdgeFirst(unavailableMoves).map((move) => renderTechnique(move, false))}</div>
            </details>}
          </div>
          {onTrain && <div className="arena-help">
            <span>{isOrdering ? "Finish this sequence before opening training." : pendingVideo
              ? `Your reps are saved. Watch the full ${pendingVideo.name} video in Training to unlock it.`
              : offerLesson ? `Complete 5 clean reps and watch the full ${lesson.name} video, then return to this match.`
              : "Learn more techniques to build your options."}</span>
            <button type="button" className="secondary-button full" disabled={isOrdering} onClick={() => {
              announce("Opening training. Your current match stays available.");
              onTrain(pendingVideo?.id ?? (offerLesson ? lesson.id : undefined));
            }}>
              <BookOpen size={16} />{offerLesson && !pendingVideo ? `Train ${lesson.name}` : 'Open training'}
            </button>
          </div>}
        </aside>

        <div className="panel sequence-panel" aria-label="Exchange history and technique sequence">
          {!showLog && history}

          {selectedMove && isOrdering ? (
            <>
              <div className="section-heading" ref={orderRef} tabIndex={-1}>
                <div>
                  <h2>{selectedMove.name}</h2>
                  <p className="arena-setup">{positionLabel} · {moveHint(selectedMove)}</p>
                  <p>Use the arrows to order the steps. {speedEnabled && "Perfect early submissions earn a speed bonus. "}Auto-submits at zero.</p>
                </div>
              </div>
              <div className="order-stack" role="list" aria-label={`${selectedMove.name} step order`}>
                {selectedOrder.map((step, index) => (
                  <div key={step} className="order-card" role="listitem">
                    <span aria-label={`Step ${index + 1}`}>{index + 1}</span>
                    <p><TechniqueStep move={selectedMove} step={step} /></p>
                    <div>
                      <button type="button" aria-label={`Move step ${index + 1} up: ${step}`} disabled={index === 0 || !isOrdering} onClick={() => moveStep(index, -1)}><ArrowUp size={16} /></button>
                      <button type="button" aria-label={`Move step ${index + 1} down: ${step}`} disabled={index === selectedOrder.length - 1 || !isOrdering} onClick={() => moveStep(index, 1)}><ArrowDown size={16} /></button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="sequence-actions">
                <button type="button" className="primary-button" onClick={resolveCombatTurn}><Check size={16} />Submit sequence</button>
                <span className="clock-pill" role="timer" aria-live="off">{combat.secondsLeft}s remaining</span>
              </div>
            </>
          ) : combat.result ? (
            <div className={`result-card ${tied ? "is-tie" : playerSucceeded ? "success" : "danger"}`} data-finished={isFinished ? "true" : undefined}>
              <h2>{isFinished ? "Match complete" : "Exchange settled"}</h2>
              <p>{combat.result.headline}</p>
              <SubmissionDetails submission={combat.result.submission} />
              <p>{isFinished ? "Start a new match when you are ready." : "The next exchange begins from the position shown above."}</p>
            </div>
          ) : (
            <div className="empty-state">
              <h2>Your next move</h2>
              <p>{unlockedMoves.length ? `Choose a move, then order its steps in ${arenaSeconds[arenaMode]} seconds.` : nextStep}</p>
            </div>
          )}
        </div>
      </section>
    </>
  );
}

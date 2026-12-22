import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, Check, Play, RotateCcw, Shield, Swords, Trophy } from "lucide-react";
import { TechniqueStep } from './TechniqueText.js';
import { arenaModes, arenaModeLabels, defaultArenaSeconds } from '../arenaModes.js';
import { beltLabels, trainingStartPositions } from "../data/curriculum.js";
import { createArenaState, getArenaPositionLabel, getPositionForSide } from "../arena/outcome.js";
import IllustratedTechnique from './IllustratedTechnique.jsx';
import { usesIllustrations } from '../unreal/gameplayClips.js';
import GrapplingSnapshotStage from "./GrapplingSnapshotStage.jsx";
import GrapplingStage from "./GrapplingStage.jsx";
import StancePicker from "./StancePicker.jsx";
import UnrealAthlete from "./UnrealAthlete.jsx";
import { resolveArenaUnityPlayback } from "../unity/bridge.js";
import { usesUnrealAthlete } from "../unreal/athlete.js";

import { MATCH_GREETING, findMatchMoment, matchResultMoment, prefersReducedMotion } from "../unreal/matchMoments.js";
import { DEFAULT_STANCE, findStance, stanceLoop } from "../unreal/stances.js";
import { resolveArenaClipPlayback } from "../unreal/techniqueIds.js";

function startsFrom(move, position) {
  return move.id === "protect-position" || move.starts?.includes(position);
}

function requiredPosition(move) {
  const labels = [...new Set((move.starts ?? []).map((position) => getArenaPositionLabel(position)))];
  return labels.length ? `Requires ${labels.join(" or ").toLowerCase()}.` : "Unavailable in this position.";
}

// One athlete in the scoreboard. A player who chose the Unreal athlete is
// shown as a round portrait: the face, hair and beard from the Fighter Creator
// above the collar of the gi jacket in its color. Everyone else keeps the two
// gi swatches. The name beside it says who it is, so the picture is hidden
// from screen readers like the swatches.
function AthleteScore({ athlete, belt, stripes = 0, reverse = false }) {
  const portrait = usesUnrealAthlete(athlete);
  return (
    <div className={`fighter-card ${reverse ? "reverse" : ""} ${portrait ? "has-portrait" : ""}`.replace(/\s+/g, " ").trim()}>
      {portrait ? (
        <span className="mini-portrait" aria-hidden="true">
          <UnrealAthlete fighter={athlete} belt={belt} />
        </span>
      ) : (
        <span className="snapshot-kit" aria-hidden="true">
          <i style={{ background: athlete.giTop }} />
          <i style={{ background: athlete.giPants }} />
        </span>
      )}
      <span>
        <strong>{athlete.name}</strong>
        <small>{beltLabels[belt] ?? belt}{stripes ? ` · ${stripes} stripe${stripes === 1 ? "" : "s"}` : ""}</small>
      </span>
    </div>
  );
}

export default function CombatArenaView({
  fighter,
  beltStatus,
  combat,
  setCombat,
  arenaMode = "traditional",
  arenaSeconds = defaultArenaSeconds,
  onModeChange,
  npcs,
  unlockedMoves,
  canTrainForArena,
  chooseCombatMove,
  resolveCombatTurn,
  startCombat,
  notify,
  onTrain,
  onStanceChange,
  onOpponentChange,
}) {
  const [announcement, setAnnouncement] = useState("");
  const [preferredStart, setPositionStart] = useState('mount-bottom');
  const [standingStillPair, setStandingStillPair] = useState(null);
  const nextActionRef = useRef(null);
  const orderRef = useRef(null);
  const chooseRef = useRef(null);
  const matRef = useRef(null);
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
  const selectedMove = unlockedMoves.find((move) => move.id === combat.selectedMoveId);
  const fittingMoves = unlockedMoves.filter((move) => startsFrom(move, position));
  const unavailableMoves = unlockedMoves.filter((move) => !startsFrom(move, position));
  const canStartFrom = (start) => unlockedMoves.some((move) => startsFrom(move, start));
  const positionStart = canStartFrom(preferredStart) ? preferredStart : trainingStartPositions.find(canStartFrom) ?? preferredStart;
  const isOrdering = combat.active && combat.phase === "ordering";
  const canChoose = combat.active && combat.phase === "selecting";
  const isFinished = combat.phase === "finished" || combat.result?.finished === true;
  const canStart = !combat.active || isFinished;
  const canSetMode = canStart || (canChoose && combat.round === 1);
  // After a transition, a limited set of unlocked moves can leave the player
  // without a response. Return to a playable position for the next exchange.
  const resumeStart = !canStart && !fittingMoves.length && unlockedMoves.length
    ? (canStartFrom(combat.startPosition) ? combat.startPosition : unlockedMoves[0].starts[0])
    : null;
  const nextStep = !unlockedMoves.length
    ? (canTrainForArena ? "Complete 5 clean reps of an Arena technique in Training to unlock it." : "No unlocked techniques are available. Check Arena availability in Admin.")
    : resumeStart ? `Continue from ${getArenaPositionLabel(resumeStart).toLowerCase()} with the current round and score.`
    : canStart ? "Start your match, then choose a move for the current position."
    : isOrdering ? "Arrange the selected technique below, then execute."
    : combat.phase === "result" ? "Prepare your next action to continue from the settled position."
    : `Select your response from ${positionLabel.toLowerCase()}.`;
  const selectedOrder = combat.order ?? [];
  const unityPlayback = resolveArenaUnityPlayback(combat.result);
  // The Unreal clip the settled exchange asks for. Every technique has a clip
  // id, also one Unity cannot animate. Nothing plays until every performer the
  // technique needs has published clips (techniqueClipPerformers), except the
  // one owner-published draft, for its own performer, and only
  // after an exchange that started from the technique's clip start. Without one
  // the stage is told null, so it plays no clip at all.
  const clipPlayback = resolveArenaClipPlayback(combat.result);
  const illustrated = Boolean(combat.result?.move) && usesIllustrations();
  // Both athletes on their feet and no exchange result on screen (choosing a
  // technique clears it, in any round): the stance is what shows.
  const idleStanding = !combat.result && combat.position === 'standing';
  const pair = JSON.stringify([fighter.id, opponent.id]);
  const showFighters = idleStanding && standingStillPair === pair;
  const showNamedStance = stance => {
    if (showFighters && stance !== DEFAULT_STANCE) setStandingStillPair(null);
  };
  // A match that starts on the feet asks for the greeting (startCombat in
  // src/App.jsx). It plays in the stance loop's place, once, and only there.
  const greeting = combat.greeting === true && idleStanding;
  // A finished match ends on a match moment once Unreal has rendered it: the
  // win or the loss. The mat window then offers that clip and the final
  // exchange side by side. Someone who asks for reduced motion starts on the
  // final exchange, which is the picture a finished match showed before.
  const resultMoment = isFinished ? matchResultMoment(combat.result) : null;
  const resultSignal = resultMoment && findMatchMoment(resultMoment) ? combat.result.animationSignal ?? null : null;
  // The picture the finished match is showing: "result" (its match moment),
  // "exchange" (the final exchange) or "none" (the moment could not be shown,
  // so there is nothing to choose). It is kept with the match, for the one
  // result named by `signal` (combat.resultView, never saved), and not with
  // this screen: after a visit to Training the picture the player chose is
  // still the one that shows. Until it is kept, the match shows the picture it
  // opens on.
  const openingView = prefersReducedMotion() ? "exchange" : "result";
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
    if (resultSignal !== null) keepResultView(openingView, true);
  }, [resultSignal]);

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
    keepResultView(view);
    // The pressed button shows the choice. This says it once, spoken only.
    setAnnouncement(view === "result" ? "Showing the match result." : "Showing the final exchange.");
  };

  useEffect(() => {
    const previousPhase = lastPhaseRef.current;
    lastPhaseRef.current = combat.phase;
    if (combat.phase === "result") nextActionRef.current?.focus({ preventScroll: true });
    if (combat.phase === "ordering") {
      orderRef.current?.focus({ preventScroll: true });
      orderRef.current?.scrollIntoView({ behavior: "instant", block: "start" });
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

  const begin = (startPosition) => {
    startCombat(opponent, startPosition);
    announce(`Match started against ${opponent.name} from ${getArenaPositionLabel(startPosition)}. Choose your first technique.`, "success");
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
      startPosition: "standing",
      selectedMoveId: null,
      order: [],
      secondsLeft: 0,
      orderDeadline: null,
      playerExchanges: 0,
      npcExchanges: 0,
      playerPoints: 0,
      npcPoints: 0,
      bestPlayer: null,
      bestNpc: null,
      result: null,
      greeting: false,
      resultView: null,
      log: [`${nextNpc.name} selected. Choose a starting position.`],
    }));
    announce(`${nextNpc.name} selected. Ready for a new match.`);
  };

  const prepareNextAction = () => {
    if (!unlockedMoves.length) return;
    const reset = resumeStart ? createArenaState(resumeStart) : null;
    const label = getArenaPositionLabel(reset ?? combat);
    const message = reset
      ? `Exchange ${combat.round} returns to ${label.toLowerCase()}. The score is unchanged.`
      : `Ready for exchange ${combat.round}. Choose a technique from ${label.toLowerCase()}.`;
    setCombat((current) => ({
      ...current,
      ...reset,
      result: reset ? null : current.result,
      active: true,
      phase: "selecting",
      selectedMoveId: null,
      order: [],
      log: [message, ...(current.log ?? [])].slice(0, 8),
    }));
    announce(message);
  };

  const restart = () => {
    if (combat.active && !window.confirm("Restart this match? Current exchange scores will be reset.")) {
      announce("Restart cancelled. Your current match is unchanged.");
      return;
    }
    // Whether focus is on the stance loop's own controls, which a greeting would take away.
    stanceFocusRef.current = Boolean(matRef.current?.querySelector('.unreal-clip-stage[data-kind="stance"]')?.contains(document.activeElement));
    const startPosition = createArenaState(combat.startPosition).position;
    startCombat(opponent, startPosition);
    announce(`Match restarted against ${opponent.name} from ${getArenaPositionLabel(startPosition)}.`, "success");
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
    announce(`Step ${index + 1} moved to position ${target + 1}.`);
  };

  const renderTechnique = (move, available) => (
    <button
      type="button"
      key={move.id}
      className={`${combat.selectedMoveId === move.id ? "selected" : ""} ${available ? "" : "unavailable"}`.trim()}
      disabled={!available || !canChoose}
      aria-pressed={combat.selectedMoveId === move.id}
      data-category={move.category}
      onClick={() => {
        chooseCombatMove(move);
        announce(`${move.name} selected. You have ${arenaSeconds[arenaMode]} seconds to order ${move.steps.length} steps.`);
      }}
    >
      <span>{move.name}</span>
      <small>{available ? `${move.category} · ${move.steps.length} steps` : requiredPosition(move)}</small>
    </button>
  );

  return (
    <>
      <div className="arena-page-heading">
        <div>
          <h1>Grappling arena</h1>
          <p>Choose your technique. See who earns control.</p>
        </div>
        <button type="button" className="ghost-button" title="Restart match" disabled={!canStartFrom(combat.startPosition ?? "standing")} onClick={restart}>
          <RotateCcw size={16} />Restart match
        </button>
      </div>

      <section className="combat-grid" aria-label="Grappling match">
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>

        <div className="panel arena-panel">
          <div className="arena-top" aria-label="Match scoreboard">
            <AthleteScore athlete={fighter} belt={beltStatus.belt} stripes={beltStatus.stripes} />
            <div className="round-core">
              <span>{isFinished ? "Final score" : `Round ${combat.round} of 8`}</span>
              <strong key={`${combat.playerExchanges ?? 0}-${combat.npcExchanges ?? 0}`} aria-label={`${fighter.name}: ${combat.playerExchanges ?? 0} exchanges. ${opponent.name}: ${combat.npcExchanges ?? 0} exchanges.`}>
                {combat.playerExchanges ?? 0}<span aria-hidden="true"> : </span>{combat.npcExchanges ?? 0}
              </strong>
              <small>Exchanges won</small>
            </div>
            <AthleteScore athlete={opponent} belt={opponent.belt} stripes={opponent.stripes} reverse />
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
            <GrapplingStage
              idleStanding={idleStanding}
              showStandingFighters={showFighters}
              moveId={unityPlayback?.moveId}
              performerSide={unityPlayback?.performerSide}
              clipMoveId={clipPlayback ? clipPlayback.clipMoveId : null}
              clipPerformerSide={clipPlayback?.performerSide}
              moveLabel={combat.result?.techniqueName}
              signal={combat.result?.animationSignal}
              momentId={momentId}
              onMomentDone={momentDone}
              fighter={fighter}
              fighterBelt={beltStatus}
              opponent={opponent}
              unavailableReason={!combat.result ? 'The settled position is shown until a supported exchange succeeds.' : 'This exchange has no matching successful Unity animation yet.'}
              illustrated={illustrated}
              fallback={illustrated
                ? <IllustratedTechnique move={combat.result.move} result={combat.result} state={combat} fighter={fighter} fighterBelt={beltStatus} opponent={opponent} />
                : <GrapplingSnapshotStage standingCast={idleStanding} state={combat} fighter={fighter} fighterBelt={beltStatus} opponent={opponent} result={combat.result} onReplay={() => announce(`Reviewing the settled position: ${positionLabel.toLowerCase()}.`)} />}
            />
            {idleStanding && (
              <header className="mat-window-header">
                <div className="segmented mat-view-toggle" role="group" aria-label="Standing view">
                  <button type="button" className={showFighters ? 'active' : undefined} aria-pressed={showFighters} onClick={() => setStandingStillPair(pair)}>Your fighters</button>
                  <button type="button" className={showFighters ? undefined : 'active'} aria-pressed={!showFighters} onClick={() => setStandingStillPair(null)}>Stance animation</button>
                </div>
              </header>
            )}
          </div>

          {idleStanding && onStanceChange && (
            <StancePicker
              value={fighter.stance}
              note={stanceNoteFor(fighter.stance)}
              onReselect={showNamedStance}
              onChange={(stance) => {
                showNamedStance(stance);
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

          {combat.result && (
            <div
              className={`arena-outcome ${combat.result.playerWins ? "success" : "is-opponent"}`}
              role="status"
              aria-live="polite"
              aria-atomic="true"
              aria-label={isFinished ? "Match result" : "Settled exchange"}
              data-finished={isFinished ? "true" : undefined}
            >
              <span>{isFinished && <Trophy size={16} aria-hidden="true" />} {combat.result.headline}</span>
              <small>{combat.result.line}</small>
              <small>Current position: {positionLabel.toLowerCase()}.</small>
            </div>
          )}

          <div className="combat-actions">
            {canStart ? (
              <>
                <select aria-label="Choose opponent" value={opponent.id} onChange={changeOpponent}>
                  {npcs.map((npc) => <option key={npc.id} value={npc.id}>{npc.name} · {beltLabels[npc.belt] ?? npc.belt}</option>)}
                </select>
                <button type="button" className="primary-button" disabled={!canStartFrom("standing")} onClick={() => begin("standing")}><Play size={15} />Standing Start</button>
                <button type="button" className="secondary-button" disabled={!canStartFrom("kneeling")} onClick={() => begin("kneeling")}>Kneeling Start</button>
                <label className="position-start-choice">Your starting position
                  <select aria-label="Your starting position" value={positionStart} onChange={(event) => setPositionStart(event.target.value)}>
                    {trainingStartPositions.map((position) => <option key={position} value={position} disabled={!canStartFrom(position)}>{getArenaPositionLabel(position)}</option>)}
                  </select>
                </label>
                <button type="button" className="secondary-button" disabled={!canStartFrom(positionStart)} onClick={() => begin(positionStart)}>Position Start</button>
              </>
            ) : isOrdering ? (
              <>
                <button type="button" className="primary-button" onClick={resolveCombatTurn} disabled={!selectedMove}><Check size={16} />Execute Technique</button>
                <span className="clock-pill" role="timer" aria-live="off">{combat.secondsLeft}s remaining · the displayed order submits when time ends</span>
              </>
            ) : combat.phase === "result" || !fittingMoves.length ? (
              <button type="button" ref={nextActionRef} className="primary-button" disabled={!unlockedMoves.length} onClick={prepareNextAction}><Play size={16} />Prepare Next Action</button>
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
          <div className="combat-moves">
            <div className="combat-group">
              <h3>Available from this position · {fittingMoves.length}</h3>
              {fittingMoves.map((move) => renderTechnique(move, true))}
              {!fittingMoves.length && unlockedMoves.length > 0 && <p className="arena-help">{resumeStart
                ? "No unlocked move starts here. Prepare your next action to continue the match."
                : "No unlocked move starts here. Pick a starting position for one of your techniques."}</p>}
            </div>
            {unavailableMoves.length > 0 && <details className="unavailable-techniques">
              <summary>Other positions · {unavailableMoves.length}</summary>
              <div className="combat-group">{unavailableMoves.map((move) => renderTechnique(move, false))}</div>
            </details>}
          </div>
          {onTrain && <div className="arena-help">
            <span>{isOrdering ? "Finish this sequence before opening training." : "Learn more techniques to build your options."}</span>
            <button type="button" className="secondary-button full" disabled={isOrdering} onClick={() => { announce("Opening training. Your current match stays available."); onTrain(); }}><BookOpen size={16} />Open training</button>
          </div>}
        </aside>

        <div className="panel sequence-panel" aria-label="Technique sequence and exchange history">
          {selectedMove && isOrdering ? (
            <>
              <div className="section-heading" ref={orderRef} tabIndex={-1}>
                <div>
                  <h2>{selectedMove.name}</h2>
                  <p>{arenaModeLabels[arenaMode]} mode · Use the arrows to order the steps. Your order submits when time runs out.</p>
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
            <div className={`result-card ${combat.result.playerWins ? "success" : "danger"}`} data-finished={isFinished ? "true" : undefined}>
              <h2>{isFinished ? "Match complete" : "Exchange settled"}</h2>
              <p>{combat.result.headline}</p>
              <p>{isFinished ? "Start a new match when you are ready." : resumeStart || !unlockedMoves.length ? nextStep : "The next exchange begins from the position shown above."}</p>
            </div>
          ) : (
            <div className="empty-state">
              <Shield size={28} aria-hidden="true" />
              <h2>Your next move</h2>
              <p>{unlockedMoves.length ? `Choose a technique to start the ${arenaSeconds[arenaMode]}-second timer. Put the steps in order before time runs out.` : nextStep}</p>
            </div>
          )}

          <div className="combat-log" role="log" aria-label="Exchange history" aria-live="polite" aria-relevant="additions">
            <h3>Exchange history</h3>
            {(combat.log ?? []).map((line, index) => <p key={`${line}-${index}`}>{line}</p>)}
            {!combat.log?.length && <p className="combat-log-empty">Your exchanges will appear here when the match begins.</p>}
          </div>
        </div>
      </section>
    </>
  );
}

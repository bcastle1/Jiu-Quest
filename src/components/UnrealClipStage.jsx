import { useEffect, useId, useReducer, useRef, useState } from 'react';
import { Box, Pause, Play, RotateCcw, SkipForward } from 'lucide-react';
import { standingMediaUrl } from '../unreal/standingMedia.js';
import { arenaPlaybackClip } from '../arena/playbackClip.js';
import { UNREAL_CLIP_LOOK, unrealClipViews } from '../unreal/techniqueClips.js';
import { gameplayClipViews, STRAIGHT_ARM_LOCK_CLIP_ID } from '../unreal/gameplayClips.js';
import OpeningOrbitDialog from './OpeningOrbitDialog.jsx';
import DownloadConfirmation from './DownloadConfirmation.jsx';
import StandingPair from './StandingPair.jsx';
import TechniqueFaceCanvas from './TechniqueFaceCanvas.jsx';
import { hasFeminineBody } from '../unreal/athleteBody.js';
import { selectedAthleteSkinTone } from '../unreal/athleteSkin.js';
import { selectedFacialHair } from '../unreal/facialHair.js';
import { clipFaceTrack, selectedAnimationFace } from '../unreal/clipFace.js';
import { studyProfiles, studyRank } from '../unreal/studyCast.js';
import { CLIP_SPEEDS, PASSING_MOMENT_PATIENCE, clipFrameAt, clipFrameTime, initialPlayback, keepsMoment, nextViewAfterFailure, playbackReducer, scrubberText, shouldPlay, speedLabel, techniqueNote, transportFace, watchedTrainingFilm } from '../unreal/clipPlayback.js';
import './UnrealClipStage.css';

const CAMERA_LABELS = { side: 'Side', front: 'Front' };
const reducedMotionQuery = () => (typeof window === 'undefined' ? null : window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null);

// The video supplies the playback clock for the 3D player. When the browser
// uses a recorded take, TechniqueFaceCanvas fits both athletes to that frame.
// If no take can play, the parent supplies the fallback picture.
// kind 'stance' is a loop held on the feet. kind 'technique' plays once, rests
// on its last frame and offers Replay; with `study` (Training) it also offers
// speeds and a scrubber. `camera` and `rate` may be held by the parent so a
// remount keeps the person's choice. A technique clip calls `onUnavailable`
// with its move id once, after it has handed over to `fallback` because none
// of its views can play. kind 'moment' is a match moment: the greeting before
// a match, or the end of a match the player won or lost (see MomentClip).
export default function UnrealClipStage({ kind = 'stance', ...props }) {
  if (kind === 'technique') return <TechniqueClip {...props} />;
  if (kind === 'moment' && props.moveId !== 'match_greeting') return <MomentClip {...props} />;
  return <StandingPair {...props} />;
}

// A still of the frame a video shows now, drawn into a canvas of the clip's
// size. Null where nothing can be drawn: no video element, or no canvas here.
function frameStill(video, clip) {
  if (!video || typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  try {
    const still = document.createElement('canvas');
    still.width = clip.width;
    still.height = clip.height;
    const context = still.getContext('2d');
    if (!context) return null;
    context.drawImage(video, 0, 0, clip.width, clip.height);
    return still;
  } catch {
    return null;
  }
}

function TechniqueClip({ moveId, performerSide = 'fighter', trainingClip, moveLabel, settledPosition, continuity, fighter, opponent, fighterBelt, opponentBelt, study = false, fallback = null, camera: chosenCamera, onCameraChange, rate: chosenRate, onRateChange, onUnavailable, onTrainingComplete, trainingReplay = 0, trainingPaused = false }) {
  const id = useId();
  const { openingPose, endPose, pinCorrection, heldFrame } = continuity ?? {};
  const [viewer, setViewer] = useState(null);
  const viewerTrigger = useRef(null);
  const viewportRef = useRef(null);
  const videoRef = useRef(null);
  // Where to put the new file after a camera change: a frame, or null.
  const resumeFrame = useRef(null);
  const [failed, setFailed] = useState([]);
  const [ownCamera, setOwnCamera] = useState(null);
  const allViews = trainingClip ? [trainingClip] : gameplayClipViews(moveId, performerSide);
  const views = allViews.filter((view) => !failed.includes(view.camera));
  const wanted = chosenCamera ?? ownCamera;
  const [state, dispatch] = useReducer(playbackReducer, undefined, () => initialPlayback({
    reducedMotion: Boolean(reducedMotionQuery()?.matches),
    hidden: typeof document !== 'undefined' && document.hidden === true,
    canWatchView: typeof window !== 'undefined' && typeof window.IntersectionObserver === 'function',
    rate: chosenRate ?? 1,
  }));
  // Preparing the next exchange keeps the completed pair on the same frame.
  // A skipped, paused or newly remounted film would show an earlier pose.
  // In that case display the settled position supplied by the Arena instead.
  const clip = settledPosition && !state.ended ? null : views.find((view) => view.camera === wanted) ?? views[0] ?? null;
  // A whole technique uses one directed shot and names no camera.
  const film = clip?.kind === 'film';
  const player = studyRank(fighter, 'fighter', fighterBelt);
  const rival = studyRank(opponent, 'opponent', opponentBelt);
  const cast = clip?.appearance?.(fighter, opponent, player, rival);
  const profiles = cast && studyProfiles(fighter, opponent);
  const scene = cast ? clip.video + cast.fragment + JSON.stringify(profiles) : null;
  const canvasRef = useRef(null);
  const [rendered, setRendered] = useState(null);
  const status = !scene ? 'fallback' : rendered?.scene === scene ? rendered.status : 'loading';
  const wardrobe = status === 'fallback' ? UNREAL_CLIP_LOOK : cast;
  useEffect(() => {
    const canvas = canvasRef.current, video = videoRef.current;
    if (!scene || !canvas || !video) return undefined;
    const controller = new AbortController();
    const signal = controller.signal;
    let timer;
    const fallbackToFilm = () => {
      if (signal.aborted) return;
      setRendered({ scene, status: 'fallback' });
      controller.abort();
    };
    canvas.addEventListener('webglcontextlost', fallbackToFilm, { signal });
    timer = setTimeout(fallbackToFilm, 15000);
    const load = async () => {
      const { mountStudy } = await clip.loadPlayer();
      if (signal.aborted) return;
      await mountStudy({ canvas, video, slug: clip.slug, cast: cast.pair, profiles, opponentWins: performerSide === 'opponent', signal, openingPose });
      clearTimeout(timer);
      if (!signal.aborted) setRendered({ scene, status: 'ready' });
    };
    load().catch(fallbackToFilm);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [scene]);
  // Keep the fitted pair visible across the keyed remount while the next
  // Unreal take loads. A paused or skipped take is never an end sample.
  useEffect(() => {
    if (!heldFrame || !endPose || !state.ended || pinCorrection || status === 'loading') return;
    const canvas = canvasRef.current ?? viewportRef.current?.querySelector('canvas.technique-face-canvas');
    const image = canvas ? frameStill(canvas, canvas) : frameStill(videoRef.current, clip);
    if (image) heldFrame.current = { pose: endPose, image };
  }, [state.ended, status, endPose, pinCorrection, heldFrame]);
  const rate = CLIP_SPEEDS.includes(chosenRate) ? chosenRate : state.rate;
  const chosenFace = selectedAnimationFace(fighter);
  const whiteFit = hasFeminineBody(chosenFace);
  const blueFit = hasFeminineBody(selectedAnimationFace(opponent));
  const rivalFace = selectedAnimationFace(opponent);
  const whiteTone = cast?.fighter.skin ?? (chosenFace && selectedAthleteSkinTone(fighter));
  const blueTone = cast?.opponent.skin ?? (rivalFace && selectedAthleteSkinTone(opponent));
  const facialHair = chosenFace && selectedFacialHair(fighter);
  // Even with the original complexions the film needs both current ranks.
  // Never swap them here. Each recording identifies the wearers itself.
  const appearanceTrack = status === 'fallback' && (clip?.skinTrack ?? clipFaceTrack(clip));
  const shaved = (cast?.fighter.shaved ? 1 : 0) | (cast?.opponent.shaved ? 2 : 0);
  const castKey = appearanceTrack ? [clip.video, chosenFace, whiteFit, blueFit, whiteTone, blueTone, facialHair,
    shaved, player.belt, player.stripes, rival.belt, rival.stripes].join('|') : null;
  const [settledFace, setSettledFace] = useState(null);
  const waitingForFace = Boolean(castKey && settledFace !== castKey);
  const trainingFilm = study && film;
  const playing = shouldPlay(state) && status !== 'loading' && !viewer && !waitingForFace
    && (!trainingFilm || (state.seen && !trainingPaused));

  useEffect(() => {
    const query = reducedMotionQuery();
    const change = () => dispatch({ type: 'reduced-motion', on: query.matches });
    query?.addEventListener('change', change);
    return () => query?.removeEventListener('change', change);
  }, []);

  // Pause while the tab is hidden; what was asked for is kept, so it resumes.
  useEffect(() => {
    const change = () => dispatch({ type: 'hidden', hidden: document.hidden });
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);

  // Keep observing Training so a hidden player cannot complete a lesson.
  // Other clips only need to wait for the first appearance.
  const hasClip = Boolean(clip);
  useEffect(() => {
    // Watch the picture itself, not the section with its controls and note.
    const viewport = viewportRef.current;
    if (!viewport || (state.seen && !trainingFilm) || typeof window.IntersectionObserver !== 'function') return undefined;
    const observer = new window.IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      const visible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
      if (visible || trainingFilm) dispatch({ type: 'visible', visible });
    }, { threshold: [0.5] });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [state.seen, hasClip, trainingFilm]);

  // Watch now restarts this film without reloading the fitted fighters.
  const previousReplay = useRef(0);
  useEffect(() => {
    const requested = trainingReplay > previousReplay.current;
    previousReplay.current = trainingReplay;
    if (!trainingFilm || !requested || !videoRef.current) return;
    videoRef.current.currentTime = 0;
    dispatch({ type: 'replay' });
  }, [trainingFilm, trainingReplay]);

  // Apply the state to the one <video>: for each new file, each start from
  // frame 0, and each change of what is wanted.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    if (!playing) { video.pause(); return; }
    // A browser may refuse to start a video nobody asked for. Then wait for Play.
    const play = () => video.play()?.catch((error) => { if (error?.name === 'NotAllowedError') dispatch({ type: 'refused' }); });
    if (canvasRef.current && !state.explicit && video.currentTime === 0) {
      // Present the first 3D frame before the video clock advances. Uploading
      // the studio on the first paint can take several frames on slower GPUs.
      let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(play); });
      return () => cancelAnimationFrame(frame);
    }
    play();
  }, [playing, state.run, clip?.video]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
  }, [rate, clip?.video]);

  // Follow the frame on screen while it plays.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !clip || !playing) return undefined;
    const report = () => { if (!video.seeking && !video.ended) dispatch({ type: 'frame', frame: clipFrameAt(clip, video.currentTime) }); };
    if (typeof video.requestVideoFrameCallback === 'function') {
      let stopped = false;
      let handle = 0;
      const tick = () => { if (stopped) return; report(); handle = video.requestVideoFrameCallback(tick); };
      handle = video.requestVideoFrameCallback(tick);
      return () => { stopped = true; video.cancelVideoFrameCallback?.(handle); };
    }
    video.addEventListener('timeupdate', report);
    return () => video.removeEventListener('timeupdate', report);
  }, [playing, clip?.video]);

  // No view is left, so the fallback shows. Say so once, after that render,
  // so the parent can follow what is on screen.
  const toldUnavailable = useRef(false);
  useEffect(() => {
    if (hasClip || settledPosition || toldUnavailable.current) return;
    toldUnavailable.current = true;
    onUnavailable?.(moveId);
  }, [hasClip, settledPosition]);

  // Let the last frame read before revealing the winner. A failed film
  // can yield immediately. Pausing or restarting cancels the handoff.
  const onFinish = continuity?.onFinish;
  useEffect(() => {
    if (viewer || !onFinish || (hasClip && !state.ended)) return;
    const timer = setTimeout(onFinish, hasClip ? 400 : 0);
    return () => clearTimeout(timer);
  }, [onFinish, hasClip, state.ended, viewer]);

  if (!clip) return fallback;

  const still = openingPose && heldFrame?.current?.pose === openingPose ? heldFrame.current.image : null;
  const title = settledPosition || moveLabel || 'Technique';
  const fighterName = fighter?.name || 'Your fighter';
  const opponentName = opponent?.name || 'Opponent';
  const performerName = performerSide === 'opponent' ? opponentName : fighterName;
  const clipLabel = settledPosition ? 'Current position' : film ? 'Technique animation' : 'Unreal Engine clip';
  const performs = (side) => (!settledPosition && side === performerSide ? ' · performs the technique' : '');
  const face = transportFace(state);
  const lastFrame = clip.frames - 1;
  const noteId = `${id}-note`;

  const confirmDownload = (event, mode) => {
    viewerTrigger.current = event.currentTarget;
    setViewer(mode);
  };

  const press = () => {
    const video = videoRef.current;
    if (state.ended && video) {
      video.currentTime = 0;
      video.play()?.catch(() => {});
    }
    dispatch({ type: 'press' });
  };
  const pickCamera = (camera) => {
    if (camera === clip.camera) return;
    const target = views.find((view) => view.camera === camera);
    const keepMoment = keepsMoment(clip, target);
    const video = videoRef.current;
    resumeFrame.current = keepMoment ? (state.ended ? lastFrame : clipFrameAt(clip, video?.currentTime ?? 0)) : null;
    dispatch({ type: 'camera', keepMoment });
    setOwnCamera(camera);
    onCameraChange?.(camera);
  };
  const pickRate = (value) => {
    dispatch({ type: 'rate', rate: value });
    onRateChange?.(value);
  };
  const seek = (frame) => {
    const video = videoRef.current;
    dispatch({ type: 'seek', frame });
    if (video) {
      video.pause();
      video.currentTime = clipFrameTime(clip, frame);
    }
  };
  const loaded = () => {
    const video = videoRef.current;
    if (video && resumeFrame.current !== null) video.currentTime = clipFrameTime(clip, resumeFrame.current);
    resumeFrame.current = null;
  };
  // A view that cannot play: try the other one, then hand over to the fallback.
  const failedView = () => {
    const gone = [...failed, clip.camera];
    resumeFrame.current = null;
    setFailed(gone);
    if (nextViewAfterFailure(allViews, gone)) dispatch({ type: 'camera', keepMoment: false });
  };

  return (
    <section
      className={study ? 'unreal-clip-stage is-technique is-study' : 'unreal-clip-stage is-technique'}
      aria-label={`${title}, ${clipLabel}`}
      aria-describedby={settledPosition ? undefined : noteId}
      data-kind="technique"
      data-hold-update={trainingFilm && playing && onTrainingComplete ? '' : undefined}
      data-setting={scene && status !== 'fallback' ? 'indoor-dojo' : undefined}
      data-move={clip.moveId}
      data-performer={performerSide}
      data-camera={clip.camera}
      data-ended={state.ended ? 'true' : 'false'}
      data-opening-pose={openingPose?.slug}
    >
      <div className="unreal-clip-frame">
        <header className="unreal-clip-heading">
          <span>{clipLabel}</span>
          <strong>{title}</strong>
          {clip.choreographyReviewed === false && <em className="unreal-clip-draft">Draft choreography</em>}
        </header>
        <div ref={viewportRef} className="unreal-clip-viewport" style={{ '--clip-ratio': `${clip.width} / ${clip.height}` }}>
          <video
            key={clip.video}
            ref={videoRef}
            src={standingMediaUrl(clip.video)}
            poster={standingMediaUrl(clip.poster)}
            width={clip.width}
            height={clip.height}
            loop={clip.loops}
            muted
            playsInline
            disableRemotePlayback
            preload="auto"
            aria-label={settledPosition || (film ? `${title}. ${performerName} performs the whole technique, from start to finish. ${fighterName} in the ${wardrobe.fighter.gi} gi and ${opponentName} in the ${wardrobe.opponent.gi} gi.` : `${title}. ${performerName} performs the technique. ${fighterName} in the white gi and ${opponentName} in the navy gi, seen from the ${clip.camera}.`)}
            onLoadedData={loaded}
            onEnded={() => {
              dispatch({ type: 'ended', lastFrame });
              if (trainingFilm && playing && !document.hidden && watchedTrainingFilm(videoRef.current, clip.fps)) {
                onTrainingComplete?.();
              }
            }}
            onError={failedView}
          />
          {pinCorrection && state.ended && <div className="arena-pin">{fallback}</div>}
          {scene && status !== 'fallback' && (
            <canvas
              key={scene}
              ref={canvasRef}
              className="study-cast-canvas"
              aria-hidden="true"
            />
          )}
          {(status === 'loading' || (status === 'fallback' && still && state.frame === 0 && !state.ended)) && (still ? <canvas className="arena-held-frame" aria-hidden="true"
            width={still.width} height={still.height} ref={node => { node?.getContext('2d')?.drawImage(still, 0, 0); }} />
            : <div className="technique-face-loading" role="status">Fitting fighters…</div>)}
          {appearanceTrack && <TechniqueFaceCanvas key={castKey} face={chosenFace} whiteTone={whiteTone} blueTone={blueTone} facialHair={facialHair} whiteFit={whiteFit} blueFit={blueFit} track={appearanceTrack} clip={clip} videoRef={videoRef} castKey={castKey} onSettled={setSettledFace}
            player={player} rival={rival} recolor={cast?.recolor} shaved={shaved} />}
          {waitingForFace && <div className="technique-face-loading" role="status">Loading your fighter…</div>}
        </div>
        {!settledPosition && <div className="unreal-clip-controls">
          <button type="button" className="unreal-clip-play" onClick={press}>
            {face === 'Pause' ? <Pause size={16} aria-hidden="true" /> : face === 'Replay' ? <RotateCcw size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
            {face}
          </button>
          {study && (
            <div className="unreal-clip-speeds" role="group" aria-label="Playback speed">
              {CLIP_SPEEDS.map((value) => (
                <button key={value} type="button" aria-pressed={value === rate} onClick={() => pickRate(value)}>{speedLabel(value)}</button>
              ))}
            </div>
          )}
          {film && clip.moveId === STRAIGHT_ARM_LOCK_CLIP_ID && (
            <button type="button" aria-haspopup="dialog" onClick={event => confirmDownload(event, 'confirm-opening')}>
              <Box size={16} aria-hidden="true" />3D opening view
            </button>
          )}
          {film && clip.viewer && (
            <button type="button" className="unreal-clip-full-view" aria-label="Full 3D · Unreal 5.9" aria-haspopup="dialog"
              onClick={event => confirmDownload(event, 'confirm-full')}
              title={`The first download is about ${clip.viewerMB} MB. Confirm to open ${title} in a new tab.`}
            >
              Full 3D<span className="clip-viewer-engine"> · Unreal 5.9</span> <span aria-hidden="true">~{clip.viewerMB} MB ↗</span>
            </button>
          )}
          {views.length > 1 && (
            <div className="unreal-clip-cameras" role="group" aria-label="Camera view">
              {views.map((view) => (
                <button key={view.camera} type="button" aria-pressed={view.camera === clip.camera} onClick={() => pickCamera(view.camera)}>
                  {CAMERA_LABELS[view.camera] ?? view.camera}
                </button>
              ))}
            </div>
          )}
          {study && (
            <input
              className="unreal-clip-scrubber"
              type="range"
              aria-label="Review movement"
              min={0}
              max={lastFrame}
              step={1}
              value={Math.min(state.frame, lastFrame)}
              aria-valuetext={scrubberText(clip, state.frame)}
              onChange={(event) => seek(Number(event.target.value))}
            />
          )}
        </div>}
        <div className="unreal-clip-legend">
          <span data-side="fighter"><i style={{ background: wardrobe.fighter.swatch }} aria-hidden="true" />{fighterName} (you): {wardrobe.fighter.gi} gi{performs('fighter')}</span>
          <span data-side="opponent"><i style={{ background: wardrobe.opponent.swatch }} aria-hidden="true" />{opponentName}: {wardrobe.opponent.gi} gi{performs('opponent')}</span>
          <small>{status !== 'fallback' ? 'Selected fighters' : appearanceTrack ? 'Gi colors are fixed in this clip.' : 'Athletes and colors are fixed in this clip.'}</small>
        </div>
      </div>
      {!settledPosition && <p className="unreal-clip-note" id={noteId}>{clip.draft === true && clip.draftNotice ? `${clip.draftNotice} ` : ''}{techniqueNote({ choreographyReviewed: clip.choreographyReviewed, reducedMotion: state.reducedMotion, film })}</p>}
      {(viewer === 'confirm-full' || viewer === 'confirm-opening') && <DownloadConfirmation
        title={title} viewerMB={clip.viewerMB}
        href={viewer === 'confirm-full' ? (study && clip.moveId === STRAIGHT_ARM_LOCK_CLIP_ID ? '/armbar/' : clip.viewer) + (cast?.fragment ?? '') : null}
        onDecision={open => {
          // Mobile Safari doesn't always restore focus to a tapped button.
          if (!open) viewerTrigger.current?.focus({ preventScroll: true });
          setViewer(open ? 'opening' : null);
        }}
      />}
      {viewer === 'opening' && <OpeningOrbitDialog
        fighter={fighter} opponent={opponent}
        performerSide={performerSide} triggerRef={viewerTrigger} onDismiss={() => setViewer(null)}
      />}
    </section>
  );
}

// A match moment (src/unreal/matchMoments.js). It plays once from the start,
// silent and inline, and never loops.
//   holdLastFrame  true for the end of a match: the clip rests on its last
//                  frame and offers Replay, and under reduced motion it waits
//                  for Play, as a technique clip does.
//                  false for the greeting, a passing moment: when it ends, is
//                  skipped or cannot play, and at once under reduced motion,
//                  `fallback` takes its place, so the box is never empty. It
//                  also gives way when its picture takes too long to start
//                  moving, or to move again after running out of data
//                  (PASSING_MOMENT_PATIENCE; see `wait` below).
//   onDone         told the move id once, when the moment has nothing more to
//                  show: a passing moment that is over, or any moment none of
//                  whose views can play.
//   backdrop       a still of the picture whose place the moment takes (the
//                  stance loop's poster, for the greeting). It fills the box
//                  until the moment's own first frame is there, so the box is
//                  not black while the files arrive.
//   onLastFrame    for a passing moment that ends on the first frame of what
//                  follows it: told a still of its last frame (a canvas) when
//                  it plays to its end, just before onDone, so what follows
//                  can show that frame until its own first frame is there.
//                  Not told when the moment is skipped or gives way early.
function MomentClip({ moveId, performerSide = 'fighter', moveLabel, fighter, opponent, holdLastFrame = false, fallback = null, backdrop, camera: chosenCamera, onCameraChange, onDone, onLastFrame }) {
  const id = useId();
  const viewportRef = useRef(null);
  const videoRef = useRef(null);
  // Where to put the new file after a camera change: a frame, or null.
  const resumeFrame = useRef(null);
  const toldDone = useRef(false);
  // A passing moment's wait for its picture (see `wait` below): the timer that
  // ends the wait, and what that timer then does, as the newest render made it.
  const waitTimer = useRef(null);
  const whenWaitIsUp = useRef(null);
  const [failed, setFailed] = useState([]);
  const [ownCamera, setOwnCamera] = useState(null);
  // A passing moment that has ended, was skipped, could not start or kept its
  // box waiting too long.
  const [passed, setPassed] = useState(false);
  const allViews = unrealClipViews(moveId, performerSide);
  const views = allViews.filter((view) => !failed.includes(view.camera));
  const wanted = chosenCamera ?? ownCamera;
  const clip = arenaPlaybackClip(views.find((view) => view.camera === wanted) ?? views[0] ?? null);
  const [state, dispatch] = useReducer(playbackReducer, undefined, () => initialPlayback({
    reducedMotion: Boolean(reducedMotionQuery()?.matches),
    hidden: typeof document !== 'undefined' && document.hidden === true,
    // A passing moment belongs to the start of a match: it does not wait to be seen.
    canWatchView: holdLastFrame && typeof window !== 'undefined' && typeof window.IntersectionObserver === 'function',
  }));
  const playing = shouldPlay(state);
  // Nothing more to show: no view can play, or a passing moment is over.
  // Under reduced motion a passing moment is over before it starts.
  const over = !clip || (!holdLastFrame && (passed || state.reducedMotion));

  const finish = () => {
    if (toldDone.current) return;
    toldDone.current = true;
    onDone?.(moveId);
  };
  // The end of a passing moment. The parent is told in the same step, so what
  // follows is drawn once, in its own place.
  const pass = () => { setPassed(true); finish(); };

  // A passing moment keeps its box waiting only so long: for its picture to
  // start moving, and to move again once it has run out of data. When a wait
  // is up the moment is over, so a slow or stalled file never holds the box on
  // a still and the moment never plays late. One wait runs at a time, and the
  // picture moving ends it. A moment that holds its last frame has no such
  // limit: it rests on its first frame until it can play, as a technique clip
  // does.
  const wait = (milliseconds) => {
    if (holdLastFrame || waitTimer.current !== null) return;
    waitTimer.current = setTimeout(() => { waitTimer.current = null; whenWaitIsUp.current?.(); }, milliseconds);
  };
  const stopWaiting = () => {
    if (waitTimer.current === null) return;
    clearTimeout(waitTimer.current);
    waitTimer.current = null;
  };
  useEffect(() => { whenWaitIsUp.current = pass; });

  useEffect(() => {
    const query = reducedMotionQuery();
    const change = () => dispatch({ type: 'reduced-motion', on: query.matches });
    query?.addEventListener('change', change);
    return () => query?.removeEventListener('change', change);
  }, []);

  // Pause while the tab is hidden; what was asked for is kept, so it resumes.
  useEffect(() => {
    const change = () => dispatch({ type: 'hidden', hidden: document.hidden });
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);

  // The wait for the first moving frame starts with the moment itself.
  useEffect(() => {
    if (over) return undefined;
    wait(PASSING_MOMENT_PATIENCE.start);
    return stopWaiting;
  }, [over]);

  // A moment that holds waits until at least half the picture is on screen.
  const hasClip = Boolean(clip);
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || state.seen || typeof window.IntersectionObserver !== 'function') return undefined;
    const observer = new window.IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.5)) dispatch({ type: 'visible', visible: true });
    }, { threshold: [0.5] });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [state.seen, hasClip]);

  // Apply the state to the one <video>: for each new file, each start from
  // frame 0, and each change of what is wanted.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    if (!playing) { video.pause(); return; }
    // A browser may refuse to start a video nobody asked for. A moment that
    // holds then waits for Play; a passing one is over.
    video.play()?.catch((error) => {
      if (error?.name !== 'NotAllowedError') return;
      if (holdLastFrame) dispatch({ type: 'refused' });
      else pass();
    });
  }, [playing, state.run, clip?.video]);

  // `fallback` is showing. Say so once, after that render, unless a handler
  // has said it already. A passing moment that gave way does not come back.
  useEffect(() => {
    if (!over) return;
    if (!holdLastFrame) setPassed(true);
    finish();
  }, [over]);

  if (over) return fallback;

  const title = moveLabel || 'Match moment';
  const fighterName = fighter?.name || 'Your fighter';
  const opponentName = opponent?.name || 'Opponent';
  const face = transportFace(state);
  const lastFrame = clip.frames - 1;
  const noteId = `${id}-note`;
  const waits = holdLastFrame && state.reducedMotion;

  const press = () => {
    const video = videoRef.current;
    if (state.ended && video) {
      video.currentTime = 0;
      video.play()?.catch(() => {});
    }
    dispatch({ type: 'press' });
  };
  const pickCamera = (camera) => {
    if (camera === clip.camera) return;
    const target = views.find((view) => view.camera === camera);
    const keepMoment = keepsMoment(clip, target);
    const video = videoRef.current;
    resumeFrame.current = keepMoment ? (state.ended ? lastFrame : clipFrameAt(clip, video?.currentTime ?? 0)) : null;
    dispatch({ type: 'camera', keepMoment });
    setOwnCamera(camera);
    onCameraChange?.(camera);
  };
  const loaded = () => {
    const video = videoRef.current;
    if (video && resumeFrame.current !== null) video.currentTime = clipFrameTime(clip, resumeFrame.current);
    resumeFrame.current = null;
  };
  const ended = () => {
    if (holdLastFrame) { dispatch({ type: 'ended', lastFrame }); return; }
    // Played to its end: its last frame is on screen, for what follows to keep.
    if (!toldDone.current && onLastFrame) {
      const still = frameStill(videoRef.current, clip);
      if (still) onLastFrame(still);
    }
    pass();
  };
  // A view that cannot play. A moment that holds tries its other view, then
  // hands over to the fallback; a passing one hands over at once.
  const failedView = () => {
    if (!holdLastFrame) { pass(); return; }
    const gone = [...failed, clip.camera];
    resumeFrame.current = null;
    setFailed(gone);
    if (nextViewAfterFailure(allViews, gone)) dispatch({ type: 'camera', keepMoment: false });
    else finish();
  };

  return (
    <section
      className="unreal-clip-stage is-moment"
      aria-label={`${title}, Unreal Engine clip`}
      aria-describedby={waits ? noteId : undefined}
      data-kind="moment"
      data-move={clip.moveId}
      data-camera={clip.camera}
      data-setting={clip.setting}
      data-held={holdLastFrame ? 'true' : 'false'}
      data-ended={state.ended ? 'true' : 'false'}
    >
      <div className="unreal-clip-frame">
        <header className="unreal-clip-heading">
          <span>Unreal Engine</span>
          <strong>{title}</strong>
        </header>
        <div ref={viewportRef} className="unreal-clip-viewport" style={{ '--clip-ratio': `${clip.width} / ${clip.height}`, backgroundImage: backdrop ? `url("${standingMediaUrl(backdrop)}")` : undefined }}>
          <video
            key={clip.video}
            ref={videoRef}
            src={standingMediaUrl(clip.video)}
            poster={standingMediaUrl(clip.poster)}
            width={clip.width}
            height={clip.height}
            loop={false}
            muted
            playsInline
            disableRemotePlayback
            preload="auto"
            aria-label={`${title}. ${fighterName} in the white gi and ${opponentName} in the navy gi, seen from the ${clip.camera}.`}
            onLoadedData={loaded}
            onPlaying={stopWaiting}
            onWaiting={() => wait(PASSING_MOMENT_PATIENCE.stall)}
            onEnded={ended}
            onError={failedView}
          />
        </div>
        <div className="unreal-clip-controls">
          {holdLastFrame ? (
            <button type="button" className="unreal-clip-play" onClick={press}>
              {face === 'Pause' ? <Pause size={16} aria-hidden="true" /> : face === 'Replay' ? <RotateCcw size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
              {face}
            </button>
          ) : (
            <button type="button" className="unreal-clip-play" onClick={pass}>
              <SkipForward size={16} aria-hidden="true" />
              Skip
            </button>
          )}
          {holdLastFrame && views.length > 1 && (
            <div className="unreal-clip-cameras" role="group" aria-label="Camera view">
              {views.map((view) => (
                <button key={view.camera} type="button" aria-pressed={view.camera === clip.camera} onClick={() => pickCamera(view.camera)}>
                  {CAMERA_LABELS[view.camera] ?? view.camera}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="unreal-clip-legend">
          <span><i style={{ background: UNREAL_CLIP_LOOK.fighter.swatch }} aria-hidden="true" />{fighterName} (you): {UNREAL_CLIP_LOOK.fighter.gi} gi</span>
          <span><i style={{ background: UNREAL_CLIP_LOOK.opponent.swatch }} aria-hidden="true" />{opponentName}: {UNREAL_CLIP_LOOK.opponent.gi} gi</span>
          <small>Athletes and colors are fixed in this clip.</small>
        </div>
      </div>
      {waits && <p className="unreal-clip-note" id={noteId}>Reduced motion is on; press Play when ready.</p>}
    </section>
  );
}

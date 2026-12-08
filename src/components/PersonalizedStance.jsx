import { useEffect, useRef, useState } from 'react';
import { Pause, Play, SkipForward } from 'lucide-react';
import { findStandingMotion, standingMotionViews } from '../unreal/standingMotion.js';
import { createStanceWardrobe, loadStanceImage, makeCanvas } from '../unreal/stanceCanvas.js';
import { installStancePlayer } from '../unreal/stancePlayer.js';
import { MATCH_GREETING, prefersReducedMotion } from '../unreal/matchMoments.js';

// The greeting and the following idle have the same registered frame zero.
// Keep their assembled pair through that cut, including on a slow connection.
const surfaces = new Map();
let previousNeutralFrame;
function surfaceFor(shot, castKey, compose) {
  const key = JSON.stringify([shot.wardrobe ? [shot.moveId, shot.sourceFrame ?? 0] : 'neutral', shot.performerSide, shot.camera, shot.singleRole, castKey]);
  if (!surfaces.has(key)) {
    const request = compose(shot);
    surfaces.set(key, request);
    request.catch(() => { if (surfaces.get(key) === request) surfaces.delete(key); });
    if (surfaces.size > 2) surfaces.delete(surfaces.keys().next().value);
  }
  return surfaces.get(key);
}

function drawStanceMat(canvas, pose) {
  const paint = canvas.getContext('2d'), { width, height } = canvas;
  paint.clearRect(0, 0, width, height);
  if (pose.mat) {
    const [x, y, w, h] = pose.crop;
    const left = x * width / 2560, plateWidth = w * width / 2560;
    paint.drawImage(pose.mat, left, y * height / 1440, plateWidth, h * height / 1440);
    // The cropped contact-shadow plate and full camera have slightly different
    // exposure at their outer boundaries. Feather the empty edges of the mat.
    const edges = paint.createLinearGradient(left, 0, left + plateWidth, 0);
    edges.addColorStop(0, 'transparent');
    edges.addColorStop(.08, 'black');
    edges.addColorStop(.92, 'black');
    edges.addColorStop(1, 'transparent');
    paint.globalCompositeOperation = 'destination-in';
    paint.fillStyle = edges;
    paint.fillRect(0, 0, width, height);
    paint.globalCompositeOperation = 'destination-over';
  }
  paint.drawImage(pose.room, 0, 0, width, height);
  paint.globalCompositeOperation = 'source-over';
}

export default function PersonalizedStance({
  moveId, performerSide = 'fighter', moveLabel = 'Standing stance', fighter, opponent,
  fighterBelt, opponentBelt, compact = false, fallback, camera: selectedCamera, onCameraChange,
  wantsPlay: selectedPlay, onWantsPlayChange, onDone, onLastFrame, opening,
  mirrored = false, opponentMoveId, opponentPerformerSide, roleOnly, onLayerReady, onLayerFailure,
}) {
  const [ownCamera, setCamera] = useState(null);
  const [ownPlay, setPlay] = useState(() => !prefersReducedMotion());
  const [failedKey, setFailed] = useState(null);
  const [readyKey, setReady] = useState(null);
  const [rivalReadyKey, setRivalReady] = useState(null);
  const canvasRef = useRef(null);
  const matRef = useRef(null);
  const firstFrame = useRef(opening);
  const [coveredKey, setCovered] = useState(null);
  const controller = useRef(null);
  const callbacks = useRef({});
  callbacks.current = { onDone, onLastFrame, onWantsPlayChange, onLayerReady, onLayerFailure };
  const greeting = moveId === MATCH_GREETING;
  const playing = greeting || (selectedPlay ?? ownPlay);
  const wantsMotion = useRef(playing);
  wantsMotion.current = playing;
  const castKey = JSON.stringify(mirrored ? {
    fighter: opponent, opponent: fighter, fighterBelt: opponentBelt, opponentBelt: fighterBelt,
  } : {fighter, opponent, fighterBelt, opponentBelt});
  const singleRole = roleOnly ?? (opponentMoveId ? 'lead' : null);
  const views = standingMotionViews(moveId, performerSide).filter(view => !singleRole || view.camera === 'side');
  const source = findStandingMotion(moveId, performerSide, singleRole ? 'side' : selectedCamera ?? ownCamera) ?? views[0];
  const shot = source && singleRole ? { ...source, singleRole } : source;
  const key = JSON.stringify([moveId, performerSide, shot?.camera, castKey, singleRole, mirrored, opponentMoveId, opponentPerformerSide]);
  const failed = !shot || failedKey === key;

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const change = () => {
      if (!query.matches) return;
      callbacks.current.onWantsPlayChange?.(false);
      if (greeting) callbacks.current.onDone?.(moveId);
      else setPlay(false);
    };
    query?.addEventListener('change', change);
    return () => query?.removeEventListener('change', change);
  }, [moveId, greeting]);

  useEffect(() => {
    if (failed) {
      if (greeting) callbacks.current.onDone?.(moveId);
      if (!shot && roleOnly) callbacks.current.onLayerFailure?.();
      return;
    }
    const canvas = canvasRef.current;
    let disposed = false, finished = false, requestId = 0, previous = null, elapsed = 0, last = -1, player;
    let waiting = null, currentMat = null;
    const active = () => !disposed && !finished && !waiting && player && wantsMotion.current && !document.hidden;
    const draw = frame => {
      if (frame === last) return;
      player.draw(frame);
      if (matRef.current) {
        const pose = poses.findLast(item => item.startFrame <= frame);
        if (currentMat !== pose) {
          drawStanceMat(matRef.current, pose);
          currentMat = pose;
        }
      }
      canvas.dataset.frame = String(frame);
      last = frame;
    };
    const fail = () => {
      if (disposed) return;
      setFailed(key);
      callbacks.current.onLayerFailure?.();
    };
    let timeout = greeting ? setTimeout(fail, 5000) : null;
    function tick(time) {
      requestId = 0;
      if (!active()) { previous = null; return; }
      if (previous !== null) elapsed += time-previous;
      previous = time;
      const phase = Math.floor(elapsed * shot.fps / 1000);
      try {
        let frame = greeting ? Math.min(phase, shot.frames-1) : phase % shot.frames;
        let index = poses.findLastIndex(item => item.startFrame <= frame);
        if (greeting && index > currentPose + 1) {
          // A slow paint can span two nearby key changes. Present each
          // registered gesture before moving on to the following pose.
          index = currentPose + 1;
          frame = poses[index].startFrame;
          elapsed = (frame + .000001) * 1000 / shot.fps;
        }
        if (index !== currentPose) {
          if (greeting) {
            for (let i = currentPose; i < index; i++) {
              poses[i].surface = null;
              poses[i].background = null;
            }
          }
          currentPose = index;
          warmAhead();
        }
        const pose = poses[index];
        if (!pose.surface) {
          previous = null;
          waiting = pose;
          timeout = greeting ? setTimeout(fail, 5000) : null;
          return;
        }
        draw(frame);
        if (greeting && frame === shot.frames-1 && phase >= shot.frames) {
          finished = true;
          const image = makeCanvas(canvas.width, canvas.height);
          image.getContext('2d').drawImage(canvas, 0, 0);
          callbacks.current.onLastFrame?.(image);
          callbacks.current.onDone?.(moveId);
          return;
        }
      } catch { fail(); return; }
      requestId = requestAnimationFrame(tick);
    }
    function sync() {
      previous = null;
      cancelAnimationFrame(requestId);
      requestId = active() ? requestAnimationFrame(tick) : 0;
    }
    controller.current = sync;
    document.addEventListener('visibilitychange', sync);
    const handoffKey = JSON.stringify([castKey, shot.camera, performerSide]);
    const neutralSide = shot.camera === 'side' && (greeting || moveId === 'standing_stance');
    const cover = firstFrame.current || (neutralSide && previousNeutralFrame?.key === handoffKey && previousNeutralFrame.image);
    if (cover) {
      canvas.getContext('2d').drawImage(cover, 0, 0, canvas.width, canvas.height);
      setCovered(key);
    }
    firstFrame.current = null;
    const compose = createStanceWardrobe(JSON.parse(castKey));
    const room = loadStanceImage(shot.background);
    const emptyRoom = singleRole && makeCanvas(1, 1);
    const matImages = new Map();
    const keys = shot.keys ?? [{ startFrame: 0, sourceFrame: 0, wardrobe: shot.wardrobe }];
    const poses = keys.map(pose => ({ startFrame: pose.startFrame, crop: pose.crop ?? shot.crop, surface: null }));
    let currentPose = 0, nextPose = 1, preparing = false;
    // Named loops revisit the same native poses on the return step.
    // Each distinct source needs just one dressed surface for the whole loop.
    const loopSurfaces = new Map();
    async function prepare(index) {
      const pose = keys[index], entry = poses[index], {crop} = entry;
      let request = loopSurfaces.get(pose.sourceFrame);
      if (!request) {
        request = surfaceFor({ ...shot, ...pose }, castKey, compose);
        if (!greeting) loopSurfaces.set(pose.sourceFrame, request);
      }
      const keyRoom = pose.background && pose.background !== shot.background ? loadStanceImage(pose.background) : room;
      let shadowPlate;
      if (singleRole) {
        const url = (pose.wardrobe ?? shot.wardrobe).bodyBackdrop;
        if (url) {
          if (!matImages.has(url)) matImages.set(url, loadStanceImage(url));
          shadowPlate = matImages.get(url);
        }
      }
      let [surface, backdrop, mat] = await Promise.all([request, keyRoom, shadowPlate]);
      if (disposed || (greeting && index < currentPose)) return;
      if (pose.sourceCrop) {
        const [x,y,w,h] = pose.sourceCrop;
        const expanded = makeCanvas(shot.width, shot.height);
        const sx = expanded.width/crop[2], sy = expanded.height/crop[3];
        expanded.getContext('2d').drawImage(surface, (x-crop[0])*sx, (y-crop[1])*sy, w*sx, h*sy);
        surface = expanded;
      }
      entry.background = emptyRoom || backdrop;
      entry.room = backdrop;
      entry.mat = mat;
      entry.surface = surface;
      if (!disposed && waiting === entry) {
        clearTimeout(timeout);
        waiting = null;
        sync();
      }
    }
    // Bake the next two full-size greeting poses in order,
    // releasing each past pose and its wardrobe before decoding more.
    async function warmAhead() {
      if (preparing || nextPose >= keys.length) return;
      preparing = true;
      try {
        while (!disposed && nextPose < keys.length && nextPose <= currentPose + 2) {
          const index = nextPose++;
          if (greeting && nextPose < keys.length && nextPose <= currentPose+2) {
            compose.preload?.({...shot,...keys[nextPose]});
          }
          if (!greeting || index >= currentPose) await prepare(index);
        }
      } catch { fail(); }
      finally { preparing = false; }
    }
    Promise.all([prepare(0), room, loadStanceImage(shot.motion.atlas)])
      .then(([, background, atlas]) => {
        if (disposed) return;
        player = installStancePlayer(canvas, shot, {surface: poses[0].surface, poses, background: emptyRoom || background, atlas});
        draw(0);
        canvas.dataset.ready = 'true';
        setReady(key);
        callbacks.current.onLayerReady?.();
        clearTimeout(timeout);
        sync();
        warmAhead();
      }).catch(fail);
    return () => {
      disposed = true;
      clearTimeout(timeout);
      cancelAnimationFrame(requestId);
      document.removeEventListener('visibilitychange', sync);
      if (neutralSide && (!greeting || finished) && canvas.dataset.ready === 'true') {
        const image = makeCanvas(canvas.width, canvas.height);
        image.getContext('2d').drawImage(canvas, 0, 0);
        previousNeutralFrame = { key: handoffKey, image };
      }
      player?.destroy();
      controller.current = null;
    };
  }, [key, failed]);

  useEffect(() => { controller.current?.(); }, [playing]);
  if (failed) {
    if (roleOnly) return null;
    if (!shot || greeting) return fallback ?? null;
    return <>{fallback}<button type="button" className="secondary-button"
      onClick={() => { setReady(null); setFailed(null); }}>Retry stance animation</button></>;
  }
  const label = moveLabel || 'Standing stance';
  const name = fighter?.name ?? 'Your fighter', rival = opponent?.name ?? 'Opponent';
  const layer = <>{singleRole && <canvas ref={matRef} width="1280" height="720" aria-hidden="true"
    className="stance-mat-canvas" data-source-role={singleRole} data-mirrored={mirrored} />}
    <canvas key={key} ref={canvasRef} width="1280" height="720" data-ready="false" data-move={moveId}
      data-stance-role={roleOnly ? 'opponent' : singleRole ? 'fighter' : undefined} data-mirrored={mirrored}
      className="stance-animation-canvas" role="img" aria-label={singleRole
        ? (roleOnly ? rival : name) + ' in ' + (roleOnly ? opponent?.stance : fighter?.stance) + ', side view.'
        : name + ' and ' + rival + ' in their selected gear, ' + shot.camera + ' view.'} /></>;
  if (roleOnly) return layer;
  return <section className={'unreal-clip-stage' + (compact ? ' compact' : '') + (greeting ? ' is-moment' : '')}
    aria-label={label + ', Unreal Engine animation'} data-kind={greeting ? 'moment' : 'stance'}
    data-camera={shot.camera} data-move={moveId} data-mirrored={mirrored} data-opponent-move={opponentMoveId}
    data-setting={greeting || moveId === 'standing_stance' ? 'indoor-dojo' : 'tatami'}>
    <header className="unreal-clip-heading"><span>Unreal Engine</span><strong>{label}</strong></header>
    <div className="unreal-clip-viewport">
      {layer}
      {opponentMoveId && <PersonalizedStance key={key} moveId={opponentMoveId} performerSide={opponentPerformerSide}
        mirrored={opponentPerformerSide === 'fighter'} roleOnly={opponentPerformerSide === 'fighter' ? 'lead' : 'other'}
        fighter={fighter} opponent={opponent} fighterBelt={fighterBelt} opponentBelt={opponentBelt} wantsPlay={playing}
        onLayerReady={() => setRivalReady(key)} onLayerFailure={() => setFailed(key)} />}
      {((readyKey !== key && coveredKey !== key && !opening) || (opponentMoveId && rivalReadyKey !== key)) &&
        <span className="stance-loading" role="status">Preparing your fighters…</span>}
    </div>
    <div className="unreal-clip-controls">
      {greeting ? <button type="button" className="unreal-clip-play unreal-clip-skip" onClick={() => callbacks.current.onDone?.(moveId)}>
        <SkipForward size={16} aria-hidden="true"/>Skip
      </button> : <button type="button" className="unreal-clip-play" onClick={() => {
        setPlay(!playing); onWantsPlayChange?.(!playing);
      }}>{playing ? <Pause size={16} aria-hidden="true"/> : <Play size={16} aria-hidden="true"/>}{playing ? 'Pause' : 'Play'}</button>}
      {!greeting && views.length > 1 && <div className="unreal-clip-cameras" role="group" aria-label="Camera view">
        {views.map(({camera}) => <button key={camera} type="button" aria-pressed={camera === shot.camera}
          onClick={() => { setCamera(camera); onCameraChange?.(camera); }}>{camera === 'front' ? 'Front' : 'Side'}</button>)}
      </div>}
    </div>
    <div className="unreal-clip-legend">
      {[fighter, opponent].map((actor, i) => <span key={i}><i aria-hidden="true"
        style={{background: 'linear-gradient(135deg,' + actor?.giTop + ' 50%,' + actor?.giPants + ' 50%)'}}/>{i ? rival : name + ' (you)'}</span>)}
    </div>
  </section>;
}

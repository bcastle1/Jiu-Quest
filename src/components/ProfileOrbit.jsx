import { useEffect, useId, useRef, useState } from 'react';
import { Orbit, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { studyLook } from '../unreal/studyCast.js';
import { capturedCamera, matchesProfileTake } from '../unreal/profileTake.js';
import { athleteHeadPicture } from '../unreal/athleteHeads.js';
import { frontArtwork } from './FrontAppearance.jsx';
import './ProfileOrbit.css';

const front = { yaw: 0, tilt: 0, zoom: 1 };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export default function ProfileOrbit({ fighter, beltStatus }) {
  const look = studyLook(fighter, 'fighter', beltStatus);
  const native = matchesProfileTake(fighter, beltStatus);
  const renderer = native ? 'unreal' : 'mesh';
  const identity = renderer + ':' + look;
  const canvas = useRef(null);
  const draw = useRef(null);
  const pointers = useRef(new Map());
  const view = useRef(front);
  const instructions = useId();
  const [active, setActive] = useState(false);
  const [loaded, setLoaded] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ready = active && loaded === identity;
  const state = failed ? 'error' : ready ? 'ready' : active ? 'loading' : 'idle';

  useEffect(() => {
    if (!active) return;
    setLoaded('');
    const request = new AbortController();
    const { signal } = request;
    const surface = canvas.current;
    function unavailable() {
      if (signal.aborted) return;
      request.abort();
      setAttempt(n => n + 1);
      setFailed(true);
      setActive(false);
      setLoaded('');
      pointers.current.clear();
      view.current = front;
    }
    const timer = setTimeout(unavailable, 20000);
    surface.addEventListener('webglcontextlost', unavailable, { signal });
    async function startScene() {
      if (native) {
        const { profileCapture } = await import('../unreal/profileCapture.js');
        if (!signal.aborted) return profileCapture(surface, view.current, signal, unavailable);
        return;
      }
      const { profileScene } = await import('../unreal/profileScene.js');
      if (signal.aborted) return;
      const artwork = frontArtwork(fighter, athleteHeadPicture(fighter));
      return profileScene(surface, look, signal, artwork.load);
    }
    startScene().then(render => {
      if (signal.aborted) return;
      clearTimeout(timer);
      draw.current = render;
      render(view.current);
      setLoaded(identity);
    }).catch(unavailable);
    return () => {
      clearTimeout(timer);
      request.abort();
      draw.current = null;
    };
  }, [active, identity]);

  function reset() {
    pointers.current.clear();
    view.current = front;
    setActive(false);
    setLoaded('');
    setFailed(false);
  }

  function move(yaw, tilt, zoom = view.current.zoom) {
    view.current = {
      yaw: view.current.yaw + yaw,
      tilt: clamp(view.current.tilt + tilt, -.14, .53),
      zoom: clamp(zoom, 1, 2.5),
    };
    setFailed(false);
    setActive(true);
    draw.current?.(view.current);
  }

  function keyDown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = native ? capturedCamera(view.current.tilt).step * Math.PI / 180 : Math.PI / 12;
    const incline = native ? Math.PI / 18 : .09;
    switch (event.key) {
      case 'ArrowLeft': move(-step, 0); break;
      case 'ArrowRight': move(step, 0); break;
      case 'ArrowUp': move(0, incline); break;
      case 'ArrowDown': move(0, -incline); break;
      case '+': case '=': move(0, 0, view.current.zoom + .3); break;
      case '-': move(0, 0, view.current.zoom - .3); break;
      case 'Escape': case 'Home': reset(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function start(event) {
    if (event.button !== 0 || pointers.current.size >= 2) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }
  function turn(event) {
    const last = pointers.current.get(event.pointerId);
    if (!last) return;
    const dx = event.clientX - last.x, dy = event.clientY - last.y;
    if (!active && Math.hypot(dx, dy) < 5) return;
    if (pointers.current.size === 2) {
      const [a, b] = pointers.current.values();
      const before = Math.hypot(a.x - b.x, a.y - b.y);
      last.x = event.clientX;
      last.y = event.clientY;
      if (before > 0) move(0, 0, view.current.zoom * Math.hypot(a.x - b.x, a.y - b.y) / before);
      return;
    }
    last.x = event.clientX;
    last.y = event.clientY;
    move((native ? -dx : dx) / event.currentTarget.clientWidth * 2 * Math.PI, dy / event.currentTarget.clientHeight * 1.4);
  }

  return (
    <div className="profile-orbit" data-state={state} data-renderer={renderer} onKeyDown={keyDown}>
      <canvas key={renderer + attempt} ref={canvas} className="profile-orbit-canvas" tabIndex={0} role="application"
        aria-label="Rotate fighter in 3D" aria-describedby={instructions}
        onPointerDown={start} onPointerMove={turn}
        onLostPointerCapture={event => pointers.current.delete(event.pointerId)} />
      <span className="profile-orbit-help" id={instructions}>
        Drag or use arrow keys to rotate and tilt. Pinch or use plus and minus to zoom. Home returns to the portrait.
      </span>
      <div className="profile-orbit-controls">
        {active ? (
          <button type="button" onClick={reset} aria-label="Front view" title="Front view">
            <RotateCcw size={17} /> Front
          </button>
        ) : (
          <button type="button" onClick={() => move(Math.PI / 5, 0)} aria-label="View fighter in 3D" title="Drag to rotate">
            <Orbit size={18} /> 3D
          </button>
        )}
        {ready && <>
          <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => move(0, 0, view.current.zoom + .5)}><ZoomIn size={18} /></button>
          <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => move(0, 0, view.current.zoom - .5)}><ZoomOut size={18} /></button>
        </>}
      </div>
      {state === 'loading' && <span className="profile-orbit-status" role="status">Loading 3D…</span>}
      {failed && <span className="profile-orbit-status" role="status">3D unavailable</span>}
    </div>
  );
}

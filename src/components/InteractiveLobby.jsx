import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronsDown, ChevronsUp, ClipboardList, MousePointer2, Trophy, UsersRound, X } from 'lucide-react';
import LobbyStandings from './LobbyStandings.jsx';
import { beltLabels } from '../data/curriculum.js';
import { studyLook } from '../unreal/studyCast.js';
import './InteractiveLobby.css';

const directions = [
  ['KeyW', 'Move forward', ArrowUp], ['KeyA', 'Move left', ArrowLeft],
  ['KeyS', 'Move backward', ArrowDown], ['KeyD', 'Move right', ArrowRight],
];
const controls = new Set([...directions.map(([code]) => code), 'Space', 'KeyE']);

async function enterUnreal(signal) {
  // Only the dedicated /lobby/ navigation needs SharedArrayBuffer. The
  // regular app, account and tournament APIs retain their normal policies.
  const worker = await navigator.serviceWorker.register('/lobby/isolate.js', { scope: '/lobby/', type: 'module' });
  const deadline = performance.now() + 9000;
  while (worker.active?.state !== 'activated') {
    signal.throwIfAborted();
    if (performance.now() > deadline) throw new Error('The browser could not prepare Unreal.');
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  signal.throwIfAborted();
  location.assign('/lobby/#tournament');
}

export default function InteractiveLobby({ fighter, rank, account, canNavigate, onBack, children, online, waiting }) {
  const dialog = useRef(null), world = useRef(null), deskButton = useRef(null);
  const launch = useRef(null);
  const input = useRef({ keys: new Set(), dx: 0, dy: 0, jump: false, paused: false });
  const [desk, setDesk] = useState(false);
  const [scores, setScores] = useState(false);
  const [aimed, setAimed] = useState(false);
  const wall = useRef(null);
  const [near, setNear] = useState(false);
  const nearby = useRef(false);
  const terminal = useRef(null);
  const [ready, setReady] = useState(false);
  const [fault, setFault] = useState('');
  const [percent, setPercent] = useState(0);
  const [size, setSize] = useState(null);
  const [locked, setLocked] = useState(false);
  const [unreal, setUnreal] = useState(() => location.pathname === '/lobby/' && window.crossOriginIsolated);
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  const look = studyLook(fighter, 'fighter', rank);
  const actor = useRef();
  actor.current = { fighter, rank };

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    world.current.focus();
    return () => {
      launch.current?.abort();
      if (world.current && document.pointerLockElement === world.current) document.exitPointerLock();
      node.close();
    };
  }, []);

  useEffect(() => {
    if (waiting || !canNavigate || desk || scores) {
      launch.current?.abort();
      setNotice('');
    }
  }, [canNavigate, waiting, desk, scores]);

  useEffect(() => {
    if (unreal || !navigator.gpu || !navigator.serviceWorker || !window.isSecureContext) return;
    const request = new AbortController();
    async function capability() {
      if (!await navigator.gpu.requestAdapter()) return;
      const response = await fetch('/lobby/engine/size.json', { signal: request.signal });
      const info = await response.json();
      if (info.bytes > 0 && !request.signal.aborted) setSize(Math.ceil(info.bytes / 1e6));
    }
    capability().catch(() => {});
    return () => request.abort();
  }, [unreal]);

  useEffect(() => {
    const target = world.current, request = new AbortController();
    const { signal } = request;
    const { fighter, rank } = actor.current;
    target.dataset.ready = 'false';
    setReady(false);
    setPercent(0);
    setAimed(false);
    input.current.focus = null;
    nearby.current = false;
    input.current.atScreen = false;
    setNear(false);
    terminal.current.hidden = true;
    wall.current.hidden = true;
    setFault('');
    function fallback() {
      if (signal.aborted) return;
      setUnreal(false);
      setNotice('Unreal is unavailable here. Using the lighter 3D view.');
    }
    import('../unreal/lobbyPlayer.js').then(({ startHall }) => {
      if (signal.aborted) return;
      return startHall(target, fighter, rank, input.current, unreal, {
        wall: wall.current, terminal: terminal.current, near: value => { nearby.current = value; setNear(value); },
        ready: () => setReady(true), progress: setPercent, fallback,
      }, signal);
    }).catch(() => {
      if (unreal) fallback();
      else if (!signal.aborted) setFault('The hall could not load. Check your connection and enable hardware acceleration.');
    });
    return () => request.abort();
  }, [look, unreal, retry]);

  useEffect(() => {
    const node = world.current, state = input.current;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    function reset() {
      state.keys.clear();
      state.dx = state.dy = 0;
      state.jump = false;
    }
    reset();
    state.paused = desk || scores;
    if (desk || scores) {
      if (document.pointerLockElement === node) document.exitPointerLock();
      deskButton.current?.focus();
      return;
    }
    setLocked(document.pointerLockElement === node);
    node.focus({ preventScroll: true });
    let drag;
    function turn(x, y) {
      state.focus = null;
      setAimed(false);
      state.dx += x * .005;
      state.dy += y * .003;
    }
    window.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || !controls.has(event.code)) return;
      if (event.code === 'Space' && event.target.closest?.('button')) return;
      event.preventDefault();
      if (event.repeat) return;
      if (event.code === 'KeyE') {
        if (nearby.current) setDesk(true);
        else if (state.atScreen) setScores(true);
      }
      else if (event.code === 'Space') state.jump = true;
      else state.keys.add(event.code);
    }, options);
    window.addEventListener('keyup', event => state.keys.delete(event.code), options);
    window.addEventListener('blur', reset, options);
    document.addEventListener('visibilitychange', reset, options);
    document.addEventListener('pointerlockchange', () => setLocked(document.pointerLockElement === node), options);
    document.addEventListener('mousemove', e => {
      if (document.pointerLockElement === node) turn(e.movementX, e.movementY);
    }, options);
    node.addEventListener('pointerdown', e => {
      if (e.button !== 0 || document.pointerLockElement === node) return;
      node.focus();
      node.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, distance: 0 };
    }, options);
    node.addEventListener('pointermove', e => {
      if (drag?.id !== e.pointerId) return;
      const x = e.clientX - drag.x, y = e.clientY - drag.y;
      drag.distance += Math.abs(x) + Math.abs(y);
      turn(x, y);
      drag.x = e.clientX;
      drag.y = e.clientY;
    }, options);
    node.addEventListener('pointerup', e => {
      if (!nearby.current && !state.atScreen && e.pointerType === 'mouse' && drag?.id === e.pointerId && drag.distance < 4) {
        node.requestPointerLock?.()?.catch(() => {});
      }
      drag = null;
    }, options);
    node.addEventListener('lostpointercapture', () => { drag = null; }, options);
    return () => { reset(); controller.abort(); };
  }, [desk, scores]);

  async function upgrade() {
    launch.current?.abort();
    launch.current = new AbortController();
    const { signal } = launch.current;
    if (window.crossOriginIsolated) { setNotice(''); setUnreal(true); return; }
    setNotice('Preparing Unreal Engine…');
    try {
      await account.queue?.flush();
      if (signal.aborted) return;
      if (account.queue?.dirty || account.queue?.error || account.syncError || !account.canResume()) {
        setNotice('Sync your fighter before switching to Unreal. You can still explore here.');
        return;
      }
      await enterUnreal(signal);
    }
    catch { if (!signal.aborted) setNotice('This browser could not start Unreal. You can still explore the hall.'); }
  }

  return <dialog ref={dialog} aria-label="Interactive tournament lobby" className="hall"
    onCancel={e => { e.preventDefault(); if (desk) setDesk(false); else if (scores) setScores(false); else onBack(); }}>
    <div ref={world} className="lobby-world" inert={desk || scores} tabIndex={0} aria-label="Walk with W A S D, turn with the mouse, jump with Space"
      data-engine={unreal ? 'unreal' : 'webgl'} />
    <LobbyStandings panel={wall} expanded={scores} inactive={desk || !ready} onExpand={() => setScores(true)} onClose={() => setScores(false)} />
    <button ref={terminal} type="button" className="hall-terminal" aria-label="Join match at laptop"
      style={{ visibility: desk || scores || !ready ? 'hidden' : 'visible' }} onClick={() => setDesk(true)}>
      <span><MousePointer2 size={16} /> Join match <ChevronsDown size={26} /></span>
    </button>
    <div className="hall-top" inert={desk || scores}>
      <div className="hall-identity">
        <span>{beltLabels[rank.belt]}</span>
        <bdi>{fighter.name}</bdi>
      </div>
      <div className="hall-actions">
        {ready && <button type="button" className="hall-scores" aria-label={aimed ? 'Face registration' : 'View leaderboard'}
          onClick={() => { input.current.focus = aimed ? 'desk' : 'board'; setAimed(!aimed); world.current.focus(); }}>
          {aimed ? <ClipboardList size={17} /> : <Trophy size={17} />} {aimed ? 'Face registration' : 'Leaderboard'}
        </button>}
        {ready && !unreal && size && canNavigate && !waiting && <button type="button" className="hall-upgrade" onClick={upgrade}>
          Launch Unreal 5.9 <small>↓ {size} MB</small>
        </button>}
        <button type="button" aria-label="Back to tournament" onClick={onBack}>
          <ArrowLeft size={18} /> Tournament
        </button>
      </div>
    </div>
    {!ready && <div className="hall-load" role="status">
      <strong>{fault || (unreal ? 'Starting Unreal Engine' : 'Entering the hall')}</strong>
      {!fault && <progress max="100" value={unreal && percent ? percent : undefined} />}
      {unreal && !fault && <span>{percent}%</span>}
      {unreal && <button type="button" onClick={() => { setUnreal(false); setNotice(''); }}>Cancel download</button>}
      {fault && <button type="button" onClick={() => setRetry(retry + 1)}>Try again</button>}
    </div>}
    {notice && <p className="hall-notice" role="status">{notice}</p>}
    {ready && !desk && !scores && <>
      <div className="hall-hints">
        <span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> Walk</span>
        <span><MousePointer2 size={15} />{locked ? 'Look · Esc to release' : 'Drag to look · Click to lock'}</span>
        <span><kbd>Space</kbd> Jump</span>
      </div>
      <div className="hall-touch">
        {directions.map(([code, name, Icon]) => <button type="button" aria-label={name} key={code}
          onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); input.current.keys.add(code); }}
          onLostPointerCapture={() => input.current.keys.delete(code)}>
          <Icon size={22} />
        </button>)}
        <button type="button" aria-label="Jump" onPointerDown={() => { input.current.jump = true; }}><ChevronsUp size={26} /></button>
      </div>
      <button className="hall-register" data-near={near} type="button" onClick={() => setDesk(true)}>
        {near ? <kbd>E</kbd> : <ClipboardList size={18} />}
        {waiting ? 'Waiting for challenger' : 'Registration'}
        {online != null && <small><UsersRound size={14} /> {online}</small>}
      </button>
    </>}
    {desk && <div className="lobby-desk">
      <header><h2>Match sign-in</h2><button type="button" ref={deskButton} aria-label="Close registration" onClick={() => setDesk(false)}><X size={20} /></button></header>
      {children}
    </div>}
  </dialog>;
}

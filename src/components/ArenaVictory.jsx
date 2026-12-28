import { useEffect, useRef, useState } from 'react';
import { ChevronRight, RotateCcw, Trophy, Volume2, VolumeX } from 'lucide-react';
import { playAnnouncement } from '../audio/matchAnnouncer.js';
import { victoryCall } from '../arena/matchCalls.js';
import { studyLook } from '../unreal/studyCast.js';
import UnrealAthlete from './UnrealAthlete.jsx';
import '../game/arenaVictory.css';

function Confetti() {
  return <div className="victory-confetti" aria-hidden="true">
    {Array.from({ length: 42 }, (_, i) => <i key={i} style={{
      left: (i * 37 % 101) + '%', top: (i * 29 % 99) + '%',
      '--drift': (i % 2 ? 1 : -1) * (6 + i % 12) + 'cqw',
      '--delay': (i % 10) * 0.1 + 's', '--angle': (i * 59 % 180) + 'deg',
    }} />)}
  </div>;
}

export default function ArenaVictory({ name, technique, moveId, ...props }) {
  const announcement = victoryCall({ name, side: props.side, moveId, technique });
  return (
    <Celebration {...props} announcement={announcement}>
      <h2><span className="victory-name" dir="auto">{announcement.winner}</span> <strong>Wins!</strong></h2>
      <div className="victory-method">By submission</div>
      <div className="victory-technique">{technique}</div>
    </Celebration>
  );
}

export function PromotionHeading({ announcement }) {
  const { greeting, lead, award, onBelt } = announcement;
  return (
    <h2>
      <bdi>{greeting}</bdi>{' '}
      <span className="rank-lead">{lead}</span>{' '}
      <strong className={onBelt ? 'new-stripe' : 'new-belt'}>{award}</strong>
      {onBelt && <>{' '}<span className="rank-belt">{onBelt}</span></>}
    </h2>
  );
}

export function Celebration({ athlete, belt, stripes, side, autoPlay, children, onContinue, announcement, voice, onVoiceChange }) {
  const { text, src, useDevice, greeting, localGreetingOnly } = announcement ?? {};
  const eventName = onContinue ? 'promotion' : 'victory';
  const look = studyLook(athlete, side, { belt, stripes });
  const canvas = useRef(null);
  const audio = useRef(null);
  const [replay, setReplay] = useState(0);
  const [status, setStatus] = useState('loading');
  const [blocked, setBlocked] = useState(false);
  const [voiceRequest, setVoiceRequest] = useState(0);
  const animate = autoPlay || replay > 0;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const surface = canvas.current;
    if (!surface) return;
    const portrait = () => {
      if (signal.aborted) return;
      controller.abort();
      setStatus('portrait');
    };
    const timer = setTimeout(portrait, 10000);
    surface.addEventListener('webglcontextlost', portrait, { signal });
    import('../unreal/studyPlayer.js').then(async ({ mountVictory }) => {
      if (signal.aborted) return;
      await mountVictory({
        canvas: surface, look, signal, reducedMotion: !animate,
        done: () => { if (!signal.aborted) setStatus('held'); },
      });
      clearTimeout(timer);
      if (!signal.aborted && animate) setStatus('playing');
    }).catch(portrait);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [look, animate, replay]);

  const ready = status !== 'loading';
  useEffect(() => {
    if (!ready || !voice || !text || (!animate && !voiceRequest)) return;
    return playAnnouncement(audio.current, { text, useDevice, greeting, localGreetingOnly }, () => setBlocked(true));
  }, [ready, voice, animate, replay, voiceRequest, text, useDevice, src, greeting, localGreetingOnly]);

  function toggleVoice() {
    const enabled = !voice || blocked;
    onVoiceChange(enabled);
    setBlocked(false);
    if (enabled) setVoiceRequest(count => count + 1);
  }

  return (
    <section className="arena-victory" data-winner={announcement?.winner && side} data-state={status} data-announcement={text} aria-label={announcement?.title ?? text}>
      <div className="victory-scene" data-motion={animate && ready}>
        <Confetti key={replay} />
        <div className="victory-cast" aria-hidden="true">
          {status === 'portrait'
            ? <UnrealAthlete fighter={athlete} belt={belt} stripes={stripes} transparent handsOnHips />
            : <canvas key={look + replay} ref={canvas} data-face={look.split('.')[0]} />}
        </div>
        <div className="victory-copy">
          <div className="victory-medal"><Trophy size={30} aria-hidden="true" strokeWidth={1.8} /></div>
          {children}
          <div className="victory-controls">
            {onContinue && <button type="button" className="rank-continue" autoFocus onClick={onContinue}>
              Continue <ChevronRight size={18} aria-hidden="true" />
            </button>}
            <button type="button" aria-label="Replay celebration" title="Replay celebration" onClick={() => {
              setStatus('loading');
              setReplay(count => count + 1);
              setBlocked(false);
            }} disabled={!ready}><RotateCcw size={onContinue ? 18 : 15} aria-hidden="true" />{!onContinue && 'Replay celebration'}</button>
            {announcement && <>
              <button type="button" onClick={toggleVoice} aria-label={onContinue ? 'Promotion announcer' : 'Victory announcer'} aria-pressed={voice && !blocked}
                title={voice && !blocked ? `Mute ${eventName} announcer` : `Hear ${eventName} announcement`}>
                {voice && !blocked ? <Volume2 size={17} /> : <VolumeX size={17} />}
              </button>
              {src && <audio ref={audio} preload="none" src={src} />}
            </>}
          </div>
          {blocked && onContinue && <div className="rank-voice-status" role="status">Voice unavailable. Tap the speaker to try again.</div>}
        </div>
      </div>
    </section>
  );
}

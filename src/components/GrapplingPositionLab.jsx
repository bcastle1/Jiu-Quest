import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeftRight, BookOpen, Check, ChevronRight, Compass, Info, Play, RotateCcw } from 'lucide-react';
import Definitions from './Definitions.jsx';
import GrapplingSnapshotStage from './GrapplingSnapshotStage.jsx';
import ReferenceBeltPanels from './ReferenceBeltPanels.jsx';
import GripPlayer from './GripPlayer.jsx';
import UnrealAthlete from './UnrealAthlete.jsx';
import { createArenaState, getArenaPositionLabel, getArenaSnapshot } from '../arena/outcome.js';
import standing from '../assets/position-lab/01-standing.webp';
import kneeling from '../assets/position-lab/02-kneeling-start.webp';
import guard from '../assets/position-lab/03-closed-guard.webp';
import halfGuard from '../assets/position-lab/04-half-guard.webp';
import sideControl from '../assets/position-lab/05-side-control.webp';
import mount from '../assets/position-lab/06-mount.webp';
import backControl from '../assets/position-lab/07-back-control.webp';
import turtle from '../assets/position-lab/08-turtle-control.webp';
import silhouettes from '../assets/position-lab/silhouettes.json' with { type: 'json' };
import { studioUrl } from '../unreal/studioTexture.js';
import { studyRank } from '../unreal/studyCast.js';
import './GrapplingPositionLab.css';

const POSITIONS = [
  {
    id: 'standing', image: standing, name: 'Standing', detail: 'Balanced grips', neutral: true,
    tip: 'Both athletes are on their feet, sharing a balanced grip exchange. Neither athlete has secured top position.',
  },
  {
    id: 'kneeling', image: kneeling, name: 'Kneeling start', detail: 'Neutral ground start', neutral: true,
    tip: 'Both athletes begin on their knees with grips established. This is a neutral starting position, before either athlete takes control.',
  },
  {
    id: 'guard-top', image: guard, name: 'Closed guard', detail: 'Legs around the waist',
    tip: 'The bottom athlete closes both legs around the other athlete’s waist. Being on top here does not mean the guard has been passed.',
  },
  {
    id: 'half-guard-top', image: halfGuard, name: 'Half guard', detail: 'One leg still trapped',
    tip: 'The bottom athlete traps one of the top athlete’s legs between both legs. That trapped leg distinguishes half guard from side control.',
  },
  {
    id: 'side-top', image: sideControl, name: 'Side control', detail: 'Chest across the torso',
    tip: 'The top athlete is past the legs and controls the torso from the side. The bottom athlete’s legs no longer surround the top athlete.',
  },
  {
    id: 'mount-top', image: mount, name: 'Mount', detail: 'Knees beside the torso',
    tip: 'The top athlete straddles the torso, with a knee on either side. This makes the top and bottom roles easy to distinguish.',
  },
  {
    id: 'back-control', image: backControl, name: 'Back control', detail: 'Seatbelt and inside hooks',
    tip: 'The controlling athlete sits behind the defender with chest-to-back contact, a seatbelt grip, and two inside hooks. Control is from behind rather than from above.',
  },
  {
    id: 'turtle-top', image: turtle, name: 'Turtle control', detail: 'Control over a compact base',
    tip: 'The defender is on knees and forearms in a compact turtle position. The other athlete controls from outside; back control has not yet been secured.',
  },
];

const GRIPS = [
  {
    id: 'gable-grip', name: 'Gable Grip', detail: 'Palm to palm',
    tip: 'The palms meet flat. Each hand wraps around the other, with the thumbs tucked beside the index fingers.',
  },
  {
    id: 's-grip', name: 'S-Grip', detail: 'Hooked fingers',
    tip: 'One palm faces up and the other faces down. The four fingers of each hand curl into a hook and catch the opposite hook.',
  },
  {
    id: 'monkey-grip', name: 'Monkey Grip', detail: 'Thumb beside the fingers',
    tip: 'Grip your opponent’s wrist with one hand. Keep your thumb beside your index finger, on the same side of the wrist as your fingers.',
  },
  {
    id: 'thumb-grip', name: 'Thumb Grip', detail: 'Thumb opposite the fingers',
    tip: 'Curl your four fingers around one side of your opponent’s wrist. Wrap your thumb around the other side, as you would when holding a bat.',
  },
];

// On narrow screens the options are a sideways rail. Keyboard focus brings its
// option fully into the rail. A pointer press does not move the rail, so the
// option stays under the finger. A browser that does not know :focus-visible
// leaves the rail where it is.
function followKeyboardFocus(event) {
  const option = event.currentTarget;
  try {
    if (option.matches(':focus-visible')) option.scrollIntoView({ block: 'nearest', inline: 'start' });
  } catch {
    // No :focus-visible in this browser.
  }
}

function roleDescription(position, side) {
  if (position.neutral) return 'Neutral position. You are the athlete on the left.';
  const subject = side === 'fighter' ? 'You' : 'Your opponent';
  if (position.id === 'back-control') return `${subject} ${side === 'fighter' ? 'control' : 'controls'} the back.`;
  if (position.id === 'turtle-top') return `${subject} ${side === 'fighter' ? 'control' : 'controls'} from outside turtle.`;
  return `${subject} ${side === 'fighter' ? 'are' : 'is'} on top.`;
}

// Keep the athletes and their grips on the original 1448 × 1086 grid. The
// floor shadows share that grid so they stay under the same contact points.
function PositionImage({ position, state, fighter, opponent, fighterBelt, opponentBelt }) {
  const [status, setStatus] = useState('loading');
  const [studioFailed, setStudioFailed] = useState(false);
  const imageRef = useRef(null);
  const id = useId();
  const silhouette = studioFailed ? undefined : { clipPath: `url(#${id})` };
  const { path, shadows } = silhouettes[position.id];
  const snapshot = getArenaSnapshot(state);
  const playerLeads = snapshot.leadSide === 'fighter';
  if (status === 'error') {
    return <GrapplingSnapshotStage state={state} fighter={fighter} opponent={opponent}
      fighterBelt={fighterBelt} opponentBelt={opponentBelt} compact unrealStills={false} />;
  }

  return (
    <figure className="grappling-snapshot-stage compact" data-position={snapshot.key}
      data-top-side={snapshot.topSide ?? 'neutral'} data-control-side={snapshot.controlSide ?? 'neutral'}>
      <div className="position-lab-scene" data-view={position.id}
        data-setting={studioFailed ? 'original' : 'indoor-dojo'}>
        {!studioFailed && <div className="position-lab-studio" aria-hidden="true">
          <img className="position-lab-wall" src={studioUrl} alt="" onError={() => setStudioFailed(true)} />
          <div className="position-lab-floor" style={{ backgroundImage: `url(${studioUrl})` }} />
        </div>}
        <div className="position-lab-pair">
          {!studioFailed && <svg viewBox="0 0 1448 1086" aria-hidden="true">
            <defs>
              <clipPath id={id} clipPathUnits="objectBoundingBox">
                <path clipRule="evenodd" transform={`scale(${1 / 1448} ${1 / 1086})`} d={path} />
              </clipPath>
              <filter id={`${id}-soft`} colorInterpolationFilters="sRGB" x="-20%" y="-50%" width="140%" height="200%">
                <feGaussianBlur stdDeviation="12" />
              </filter>
            </defs>
            <g fill="#101726" filter={`url(#${id}-soft)`}>
              {shadows.map(([cx, cy, rx, ry, angle, opacity], i) =>
                <ellipse key={i} cx={cx} cy={cy} rx={rx} ry={ry} opacity={opacity}
                  transform={`rotate(${angle} ${cx} ${cy})`} />)}
            </g>
          </svg>}
          <img ref={imageRef} className="position-lab-image" src={position.image} width={1448} height={1086}
            style={silhouette}
            alt={`${position.name}. ${position.detail}.`}
            onLoad={() => setStatus('ready')} onError={() => setStatus('error')} />
          {status === 'ready' && <ReferenceBeltPanels position={position.id} playerLeads={playerLeads}
            imageRef={imageRef} style={silhouette}
            fighterBelt={fighterBelt} opponentBelt={opponentBelt} />}
        </div>
      </div>
      <figcaption className="snapshot-caption">
        <div className="snapshot-position">
          <span>{getArenaPositionLabel(state)}</span>
          <small>Your position</small>
        </div>
        <div className="snapshot-identities">
          <div className="snapshot-athlete"><span>You<small>{playerLeads ? 'Blue' : 'White'} pants</small></span></div>
          <div className="snapshot-athlete"><span>{opponent.name}<small>{playerLeads ? 'White' : 'Blue'} pants</small></span></div>
        </div>
      </figcaption>
    </figure>
  );
}

export default function GrapplingPositionLab({
  fighter, opponent, beltStatus, opponentBelt, notify, showDefinitions, demoId, onBrowse, trainingMoves, glossaryVisit,
}) {
  const linkedPosition = POSITIONS.find(item => item.id === demoId);
  const linkedGrip = GRIPS.find(item => item.id === demoId);
  const [positionId, setPositionId] = useState(linkedPosition?.id ?? 'standing');
  const [chosenGrip, setGrip] = useState(null);
  const [controller, setController] = useState('fighter');
  const [feedback, setFeedback] = useState('Choose a position or grip to study.');
  const definitionsLink = useRef(null);
  const wasReading = useRef(false);
  useEffect(() => {
    if (wasReading.current && !showDefinitions && !linkedGrip) definitionsLink.current?.focus({ preventScroll: true });
    wasReading.current = showDefinitions;
  }, [showDefinitions, linkedGrip]);

  useEffect(() => {
    const item = linkedPosition ?? linkedGrip;
    if (!item) return;
    setGrip(linkedGrip ?? null);
    if (linkedPosition) {
      setPositionId(linkedPosition.id);
      setController('fighter');
    }
    setFeedback(`${item.name} selected. ${item.detail}.`);
  }, [linkedPosition, linkedGrip]);

  if (showDefinitions) return <Definitions trainingMoves={trainingMoves} visit={glossaryVisit} />;
  if (demoId && !linkedPosition && !linkedGrip) {
    return <section className="panel" role="status">
      <p>This demonstration is no longer available in the Lab.</p>
      <a className="position-lab-definitions" href="#definitions">Back to Definitions</a>
    </section>;
  }

  // Render the linked view immediately, without starting the previous grip's video.
  const grip = demoId ? linkedGrip : chosenGrip;
  const position = linkedPosition ?? POSITIONS.find((item) => item.id === positionId);
  const selected = grip ?? position;
  const state = createArenaState(position.id, controller);
  const fighterBelt = studyRank(fighter, 'fighter', beltStatus);
  const isBackControl = position.id === 'back-control';
  const role = roleDescription(position, controller);

  const report = (message) => {
    setFeedback(message);
    notify?.(message, 'success');
  };

  const choosePosition = (nextPosition) => {
    if (demoId && nextPosition.id !== demoId) onBrowse();
    setGrip(null);
    setPositionId(nextPosition.id);
    report(`${nextPosition.name} selected. ${roleDescription(nextPosition, controller)}`);
  };

  const chooseGrip = (item) => {
    if (demoId && item.id !== demoId) onBrowse();
    setGrip(item);
    // Use the Lab's live region so a toast won't cover the close-up on phones.
    setFeedback(`${item.name} selected. ${item.detail}.`);
  };

  const chooseController = (side) => {
    setController(side);
    report(`${position.name}. ${roleDescription(position, side)}`);
  };

  const reset = () => {
    if (demoId) onBrowse();
    setGrip(null);
    setPositionId('standing');
    setController('fighter');
    report('Neutral standing position selected. You are the athlete on the left.');
  };

  return (
    <section className="grappling-lab-grid grappling-position-lab" aria-label="Grappling position lab">
      <header className="panel position-lab-header">
        <div>
          <span className="position-lab-eyebrow"><Compass size={15} aria-hidden="true" />Arena study</span>
          <div className="position-lab-title">
            <h1>Position Lab</h1>
            <a className="position-lab-definitions" href="#definitions" ref={definitionsLink}>
              <BookOpen size={17} aria-hidden="true" />Definitions<ChevronRight size={15} aria-hidden="true" />
            </a>
          </div>
          <p>Switch roles in {POSITIONS.length} grappling positions or watch {GRIPS.length} grips up close.</p>
        </div>
        <div className="position-lab-fighter">
          <span className="position-lab-level">{beltStatus?.belt ? `${beltStatus.belt} belt progression` : 'Your position library'}</span>
          <div className="position-lab-portrait" aria-hidden="true">
            <UnrealAthlete fighter={fighter} belt={fighterBelt.belt} stripes={fighterBelt.stripes} handsOnHips />
          </div>
        </div>
      </header>

      <div className="panel position-lab-viewer">
        <div className="position-lab-viewer-heading">
          <div><h2>{selected.name}</h2><p>{grip ? grip.detail : role}</p></div>
          <button className="position-lab-reset" onClick={reset} aria-label="Reset the position lab to neutral standing">
            <RotateCcw size={15} aria-hidden="true" /><span>Reset</span>
          </button>
        </div>
        {grip ? <GripPlayer key={grip.id} grip={grip} /> : (
          <PositionImage key={position.id} position={position} state={state}
            fighter={fighter} opponent={opponent} fighterBelt={fighterBelt}
            opponentBelt={studyRank(opponent, 'opponent', opponentBelt)} />
        )}
        <div className="position-lab-observation">
          <Info size={16} aria-hidden="true" />
          <p>{selected.tip}</p>
        </div>
      </div>

      <aside className="panel position-lab-controls" aria-label="Position controls">
        <div className="position-lab-control-heading"><h2>Choose a position</h2><span>{POSITIONS.length} views</span></div>
        <div className="position-lab-options">
          {POSITIONS.map((item, index) => (
            <button key={item.id} type="button" aria-pressed={selected === item}
              className={`position-lab-option ${selected === item ? 'is-selected' : ''}`}
              onFocus={followKeyboardFocus}
              onClick={() => choosePosition(item)}>
              <span className="position-lab-number">{String(index + 1).padStart(2, '0')}</span>
              <span className="position-lab-option-copy"><span>{item.name}</span><small>{item.detail}</small></span>
              {selected === item && <Check size={15} aria-hidden="true" />}
            </button>
          ))}
        </div>

        <section className="position-lab-grips" aria-label="Grip types">
          <h2>Grip types</h2>
          <div>
            {GRIPS.map((item) => (
              <button type="button" key={item.id} aria-pressed={grip === item} onClick={() => chooseGrip(item)}>
                <img src={`/assets/grips/${item.id}.webp`} alt="" />
                <span>
                  {grip === item ? <Check size={15} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                  {item.name}
                </span>
              </button>
            ))}
          </div>
        </section>

        {!grip && <fieldset className="position-lab-role" disabled={position.neutral}>
          <legend><ArrowLeftRight size={14} aria-hidden="true" />{position.neutral ? 'Neutral start' : isBackControl ? 'Who controls the back?' : 'Who is on top?'}</legend>
          <div>
            <button type="button" aria-pressed={controller === 'fighter' && !position.neutral}
              onClick={() => chooseController('fighter')}>
              {position.neutral ? 'You · left' : isBackControl ? 'You control' : 'You on top'}
            </button>
            <button type="button" aria-pressed={controller === 'opponent' && !position.neutral}
              onClick={() => chooseController('opponent')}>
              {position.neutral ? 'Opponent · right' : isBackControl ? 'Opponent controls' : 'Opponent on top'}
            </button>
          </div>
          {position.neutral && <p>Neutral view · you are on the left.</p>}
        </fieldset>}

        <p className="position-lab-feedback" role="status" aria-live="polite" aria-atomic="true">{feedback}</p>
        <p className="position-lab-note">Find technique steps and practice guidance in Training.</p>
      </aside>
    </section>
  );
}

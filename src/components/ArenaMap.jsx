import { useImperativeHandle, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowLeftRight, ChevronDown, GitFork, Trophy } from 'lucide-react';
import { allMoves, positionLabels } from '../data/curriculum.js';
import { isMoveVisible } from '../moveAvailability.js';
import { createArenaState, getArenaPositionLabel, getPositionForSide, resolveArenaOutcome } from '../arena/outcome.js';
import { matchingThreat, playerOptions } from '../arena/positionActions.js';
import '../game/arenaMap.css';

const positions = Object.keys(positionLabels);
const alphabetic = [...allMoves].sort((a, b) => a.name.localeCompare(b.name));
const stateAt = position => ({ ...createArenaState(position), npc: { belt: 'black' }, active: true, round: 2 });
const label = position => getArenaPositionLabel(position);
const opening = position => [{ position }];

// Only show actual starting roles. A counter whose threat doesn't exist in
// this curriculum cannot be used from a neutral position.
function startsFor(move) {
  return move.starts.filter(position => playerOptions(stateAt(position), [move], allMoves).includes(move));
}

export default function ArenaMap({ ref, availability, draft }) {
  const details = useRef(null);
  const origin = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [path, setPath] = useState(() => opening('standing'));
  const [selected, setSelected] = useState(null);
  const [enabledOnly, setEnabledOnly] = useState(false);
  const { position, finish } = path.at(-1);
  const state = stateAt(position);
  const other = getPositionForSide(state, 'opponent');
  const available = allMoves.filter(move => isMoveVisible(availability, move, 'arena'));
  const enabled = playerOptions(state, available, available);
  const catalog = playerOptions(state, allMoves, allMoves);
  const rows = enabledOnly ? enabled : [...enabled, ...catalog.filter(move => !enabled.includes(move))];
  const selectedStarts = selected ? startsFor(selected) : [];

  function inspect(move) {
    setSelected(move);
    if (!move) return;
    setEnabledOnly(false);
    const starts = startsFor(move);
    setPath(opening(starts.includes(position) ? position : starts[0] ?? position));
  }

  useImperativeHandle(ref, () => ({
    show(move) {
      inspect(move);
      details.current.open = true;
      details.current.querySelector('summary').focus({ preventScroll: true });
      details.current.scrollIntoView({ block: 'start' });
    },
  }));

  function navigate(next) {
    setPath(next);
    setSelected(null);
    origin.current.focus({ preventScroll: true });
    origin.current.scrollIntoView({ block: 'nearest' });
  }

  function branch(move) {
    const basic = move.type === 'position';
    const threat = matchingThreat(move, state, allMoves);
    const next = resolveArenaOutcome(state, move, 'fighter', { opposingMove: threat });
    const holds = next.position === position;
    const result = move.isSubmission ? 'Submission win' : holds ? 'Hold position' : label(next.position);
    const status = basic ? 'Arena basic' : !isMoveVisible(availability, move, 'arena') ? 'Arena off'
      : !enabled.includes(move) ? 'Attack off' : 'Arena on';
    return (
      <li key={move.id}>
        <button type="button" data-move-id={move.id} data-end-position={move.isSubmission ? 'finish' : next.position}
          data-enabled={enabled.includes(move)} data-highlight={selected === move}
          className="map-branch" onClick={() => navigate([...path, { position: next.position, move, finish: move.isSubmission }])}>
          <span className="map-branch-info">
            <strong>{move.name}</strong>
            <small>{status} · {threat ? `Counters ${threat.name}` : move.category}</small>
          </span>
          <ArrowRight size={18} aria-hidden="true" />
          <span className="map-destination">
            {move.isSubmission && <Trophy size={16} aria-hidden="true" />}
            {result}
          </span>
        </button>
      </li>
    );
  }

  return (
    <details className="arena-map" ref={details} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>
        <GitFork size={22} aria-hidden="true" />
        <span>Technique flow chart</span>
        <ChevronDown size={20} aria-hidden="true" />
      </summary>
      {expanded && <div className="map-body">
        <p>Follow a successful move to see the next position. Switch roles to explore the other fighter’s options.
          {' '}{draft ? 'Arena labels reflect your unpublished draft.' : 'Arena labels reflect the current settings.'}</p>
        <div className="map-controls">
          <label>Starting role
            <select aria-label="Map position" value={position} onChange={event => {
              setSelected(null);
              setPath(opening(event.target.value));
            }}>
              {positions.map(id => <option key={id} value={id}>{label(id)}</option>)}
            </select>
          </label>
          <label>Find a technique
            <select aria-label="Find a technique" value={selected?.id ?? ''}
              onChange={event => inspect(allMoves.find(move => move.id === event.target.value))}>
              <option value="">All techniques</option>
              {alphabetic.map(move => <option key={move.id} value={move.id}>{move.name}</option>)}
            </select>
          </label>
          <label className="map-filter">
            <input type="checkbox" checked={enabledOnly} onChange={event => {
              setEnabledOnly(event.target.checked);
              setSelected(null);
            }} />
            Arena only
          </label>
        </div>
        {selected && <div className="map-inspection">
          <strong>{selected.name}</strong>
          {selected.scenario && <p><em>{selected.scenario}</em></p>}
          <div className="map-starts">
            <span>Works from</span>
            {selectedStarts.map(start => <button key={start} type="button" aria-pressed={position === start}
              onClick={() => setPath(opening(start))}>{label(start)}</button>)}
          </div>
        </div>}
        {path.length > 1 && <ol className="map-path" aria-label="Sequence">
          {path.map((step, index) => <li key={index}>
            {index > 0 && <ArrowRight size={14} aria-hidden="true" />}
            <button type="button" onClick={() => navigate(path.slice(0, index + 1))}>
              {step.move?.name ?? (index ? 'Switch roles' : label(step.position))}
            </button>
          </li>)}
        </ol>}
        <div className="map-origin" ref={origin} tabIndex={-1} aria-live="polite">
          {finish ? <strong><Trophy size={20} aria-hidden="true" /> Submission win · {path.at(-1).move.name}</strong> : <>
            <div><small>Fighter</small><strong>{label(position)}</strong></div>
            <button type="button" className="secondary-button" disabled={position === other}
              onClick={() => navigate([...path, { position: other }])}>
              <ArrowLeftRight size={17} aria-hidden="true" /> Switch roles
            </button>
            <div><small>Opponent</small><strong>{label(other)}</strong></div>
          </>}
        </div>
        <div className="map-navigation">
          <span>{finish ? 'Match complete' : `${rows.length} ${rows.length === 1 ? 'option' : 'options'} from here`}</span>
          <button type="button" className="ghost-button" disabled={path.length === 1}
            onClick={() => navigate(path.slice(0, -1))}><ArrowLeft size={15} aria-hidden="true" /> Back one move</button>
        </div>
        {!finish && <ul className="map-branches">{rows.map(branch)}</ul>}
        <p className="map-legend">The chart assumes all enabled techniques are learned. Players still need five clean reps to unlock each trained move.
          Arena basics fill gaps during a match. Counters need the matching attack. Only a successful submission ends the match.</p>
      </div>}
    </details>
  );
}

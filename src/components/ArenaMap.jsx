import { useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ArrowUp, ArrowLeft, ArrowRight, ArrowLeftRight, ChevronDown, GitFork, Trophy } from 'lucide-react';
import { allMoves } from '../data/curriculum.js';
import { getArenaPositionLabel as label, getPositionForSide } from '../arena/outcome.js';
import { mapPositions as positions, routeResult, techniqueMap, tracePath } from '../arena/techniqueMap.js';
import ArenaFlow from './ArenaFlow.jsx';
import '../game/arenaMap.css';

const alphabetic = [...allMoves].sort((a, b) => a.name.localeCompare(b.name));
const sharedNames = new Set(alphabetic.filter((move, i) => move.name === alphabetic[i - 1]?.name).map(move => move.name));
const opening = position => [{ position }];

export default function ArenaMap({ ref, availability, arenaStarts, arenaEnds, arenaEndsByStart, draft }) {
  const details = useRef(null);
  const origin = useRef(null);
  const controls = useRef(null);
  const [expanded, setExpanded] = useState(false);
  const [steps, setPath] = useState(() => opening('standing'));
  const [selected, setSelected] = useState(null);
  const [enabledOnly, setEnabledOnly] = useState(false);
  const graph = useMemo(() => expanded ? techniqueMap(availability, arenaStarts, arenaEnds, arenaEndsByStart) : {},
    [expanded, availability, arenaStarts, arenaEnds, arenaEndsByStart]);
  const path = expanded ? tracePath(graph, steps) : steps;
  const { position, finish } = path.at(-1);
  const other = getPositionForSide(position, 'opponent');
  const rows = graph[position]?.filter(edge => !enabledOnly || edge.enabled) ?? [];
  // Keep the preferred start first and include counter-only routes in the map.
  const configured = move => arenaStarts?.[move.id] ?? move.lessonStarts ?? move.starts;
  const startsFor = (move, only) => [...new Set([...configured(move), ...positions])].filter(from =>
    graph[from]?.some(edge => edge.move.id === move.id && (!only || edge.enabled)));
  const selectedStarts = selected ? startsFor(selected, enabledOnly) : [];
  const inspected = rows.find(edge => edge.move.id === selected?.id);

  function inspect(move, from) {
    setSelected(move);
    if (!move) return;
    if (!from) setEnabledOnly(false);
    if (from === position && !finish) return;
    const starts = startsFor(move, false);
    setPath(opening(from ?? (starts.includes(position) ? position : starts[0] ?? configured(move)[0] ?? position)));
  }

  function setFilter(value) {
    setEnabledOnly(value);
    setSelected(null);
  }

  function showExplorer() {
    requestAnimationFrame(() => {
      controls.current?.focus({ preventScroll: true });
      controls.current?.scrollIntoView({ block: 'start' });
    });
  }

  useImperativeHandle(ref, () => ({
    show(move) {
      inspect(move);
      setExpanded(true);
      details.current.open = true;
      showExplorer();
    },
  }));

  function navigate(next) {
    setPath(next);
    setSelected(null);
    origin.current.focus({ preventScroll: true });
    origin.current.scrollIntoView({ block: 'nearest' });
  }

  function follow({ move, position: next }) {
    navigate([...path, { position: next, move, finish: move.isSubmission }]);
  }

  function branch(edge) {
    const { move, threat, status, enabled, position: next } = edge;
    return (
      <li key={move.id}>
        <button type="button" data-move-id={move.id} data-end-position={move.isSubmission ? 'finish' : next}
          data-enabled={enabled} data-highlight={selected?.id === move.id}
          className="map-branch" onClick={() => follow(edge)}>
          <span className="map-branch-info">
            <strong>{move.name}</strong>
            <small>{status} · {threat ? `Counters ${threat.name}` : move.category}</small>
          </span>
          <ArrowRight size={18} aria-hidden="true" />
          <span className="map-destination">
            {move.isSubmission && <Trophy size={16} aria-hidden="true" />}
            {routeResult(edge)}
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
        <ArenaFlow graph={graph} setFilter={setFilter} onExplore={showExplorer} enabledOnly={enabledOnly} position={finish ? null : position} selected={inspected}
          onMove={edge => { inspect(edge.move, edge.from); showExplorer(); }}
          onPosition={start => { setSelected(null); setPath(opening(start)); showExplorer(); }} />
        <div className="map-explorer" ref={controls} tabIndex={-1}>
          <strong>Explore a position</strong>
          <button type="button" className="ghost-button" onClick={() => {
            details.current.querySelector('summary').focus({ preventScroll: true });
            details.current.scrollIntoView({ block: 'start' });
          }}><ArrowUp size={15} aria-hidden="true" /> Back to chart</button>
        </div>
        <p>Choose a move to follow its result. Switch roles to see the other fighter’s options.
          {' '}{draft ? 'Academy labels reflect your unpublished draft.' : 'Academy labels reflect the current settings.'}</p>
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
              {selected?.type === 'position' && <option value={selected.id}>{selected.name}</option>}
              {alphabetic.map(move => <option key={move.id} value={move.id}>
                {move.name}{sharedNames.has(move.name) ? ' · ' + move.category : ''}
              </option>)}
            </select>
          </label>
          <label className="map-filter">
            <input type="checkbox" checked={enabledOnly} onChange={event => setFilter(event.target.checked)} />
            Academy only
          </label>
        </div>
        {selected && <div className="map-inspection" aria-live="polite">
          <strong>{selected.name}</strong>
          {inspected && selected.scenario && !inspected.move.arenaEnd && (!inspected.move.lessonStarts || inspected.move.lessonStarts.includes(position))
            && <p><em>{selected.scenario}</em></p>}
          {!selectedStarts.length ? <p>{configured(selected).length
            ? 'No matching Academy route. Check the required attack and Academy availability.'
            : 'No Academy positions selected.'}</p> : <div className="map-starts">
            <span>Works from</span>
            {selectedStarts.map(start => <button key={start} type="button" aria-pressed={position === start}
              onClick={() => setPath(opening(start))}>{label(start)}</button>)}
            {inspected && <>
              {inspected.threat && <span>Against {inspected.threat.name}</span>}
              <ArrowRight size={17} aria-hidden="true" />
              <button type="button" className="map-follow" onClick={() => follow(inspected)}>
                {routeResult(inspected)}
              </button>
            </>}
          </div>}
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
          {finish ? <strong><Trophy size={20} aria-hidden="true" /> Submission win · {path.at(-1).move.name}
            {path.at(-1).move.arenaEnd && ' · ' + label(position)}</strong> : <>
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
        <p className="map-legend">The chart assumes all enabled techniques are unlocked. Players need five clean reps and one full viewing of the Training video when available.
          “Player choice” marks an immediate defensive change that costs one exchange and requires no training.
          “If needed” marks an Academy basic that fills a gap in either fighter’s learned moves after the first exchange. Counters need the matching attack. Only a successful submission ends the match.</p>
      </div>}
    </details>
  );
}

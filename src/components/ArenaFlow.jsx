import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, Trophy } from 'lucide-react';
import { flowLanes, routeResult } from '../arena/techniqueMap.js';
import { getArenaPositionLabel as label } from '../arena/outcome.js';
import '../game/arenaFlow.css';

const phases = ['Starting position', 'Make your move', 'Gain control', 'Follow up or finish'];
const universalHold = move => move.id === 'arena-defend' || move.id === 'protect-position' && !move.lessonStarts && !move.arenaEndsByStart
  && (!move.arenaEnd || move.arenaEnd === 'hold');

// Join the actual edges of the buttons. Long technique names can wrap and
// change the spacing after a font loads, or when the Admin panel resizes.
function Connectors({ lane, selected }) {
  const layer = useRef(null);
  const id = useId();
  const [paths, setPaths] = useState([]);
  useLayoutEffect(() => {
    const root = layer.current.parentElement;
    const hub = root.querySelector('.flow-hub');
    const rect = node => node.getBoundingClientRect();
    function draw() {
      const lines = [];
      const { left, top } = rect(root);
      function link(a, b, active) {
        const start = rect(a);
        const end = rect(b);
        const x = start.right - left;
        const y = start.top + start.height / 2 - top;
        const targetX = end.left - left - 1;
        const targetY = end.top + end.height / 2 - top;
        const mid = (x + targetX) / 2;
        lines.push({ active, d: 'M' + x + ',' + y + ' C' + mid + ',' + y + ' ' + mid + ',' + targetY + ' ' + targetX + ',' + targetY });
      }
      const active = node => node.dataset.highlight === 'true';
      for (const entry of root.querySelectorAll('.flow-entry')) {
        const start = entry.querySelector('.flow-start');
        for (const move of entry.querySelectorAll('[data-flow-move]')) {
          link(start, move, active(move));
          // The phone layout stacks the two halves with a single down arrow.
          if (rect(hub).left > rect(move).right) link(move, hub, active(move));
        }
      }
      for (const move of root.querySelectorAll('.flow-exits [data-flow-move]')) link(hub, move, active(move));
      setPaths(lines);
    }
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    for (const button of root.querySelectorAll('button')) observer.observe(button);
    draw();
    return () => observer.disconnect();
  }, [lane, selected]);

  return <svg ref={layer} className="flow-links" aria-hidden="true">
    <defs>{['normal', 'lit'].map(tone =>
      <marker key={tone} id={id + tone} markerWidth="7" markerHeight="8" refX="7" refY="4" orient="0" markerUnits="userSpaceOnUse">
        <path d="M0 0L7 4L0 8Z" fill={tone === 'lit' ? 'var(--gold-strong)' : 'var(--link)'} />
      </marker>
    )}</defs>
    {paths.map(({ d, active }, i) => <path key={i} d={d} fill="none" strokeWidth={active ? 2 : 1.25}
      stroke={active ? 'var(--gold-strong)' : 'var(--link)'} markerEnd={'url(#' + id + (active ? 'lit' : 'normal') + ')'} />)}
  </svg>;
}

export default function ArenaFlow({ graph, enabledOnly, setFilter, position, selected, onPosition, onMove, onExplore }) {
  const [showAll, setShowAll] = useState(false);
  const lanes = useMemo(() => flowLanes(graph, enabledOnly, showAll), [graph, enabledOnly, showAll]);

  // Direct finishes and moves that hold a position don't have an intermediate
  // hub. Show universal actions once, using the currently inspected role.
  const hubs = new Set(lanes.map(lane => lane.hub));
  const direct = showAll ? Object.entries(graph).map(([from, edges]) => [from, edges.filter(edge =>
    (!enabledOnly || edge.enabled) && (edge.move.isSubmission ? !hubs.has(from) :
      edge.position === from && (!universalHold(edge.move) || from === (position ?? 'standing')))
  )]).filter(([, edges]) => edges.length) : [];

  function roleButton(role, hub = false) {
    const lit = selected?.from === role || (selected?.position === role && !selected.move.isSubmission);
    return <button type="button" className={hub ? 'flow-hub' : 'flow-start'}
      aria-pressed={position === role} data-highlight={lit} data-flow-position={role}
      aria-label={label(role)} title={label(role)} onClick={() => onPosition(role)}>
      {hub && role === 'guard-side-bottom' ? 'Back-take setup' : label(role)}
    </button>;
  }

  function technique(edge) {
    const { from, move, position: next, status, enabled, threat } = edge;
    const result = move.isSubmission ? routeResult(edge) : label(next);
    const name = move.name + ' · ' + label(from) + ' → ' + result + ' · ' + status
      + (threat ? ' · Against ' + threat.name : '');
    return <button type="button" className="flow-move" key={move.id}
      data-flow-move={move.id} data-highlight={selected === edge} data-enabled={enabled}
      aria-label={name} title={name} onClick={() => onMove(edge)}>
      {move.isSubmission && <Trophy size={14} aria-hidden="true" />}
      <span>{move.name}{threat && <small>Against {threat.name}</small>}
        {edge.conditional && !threat && <small>If needed</small>}
        {universalHold(move) && <small>Any position</small>}
        {move.isSubmission && move.arenaEnd && <small>{label(next)}</small>}
      </span>
    </button>;
  }

  return <section className="arena-flow" aria-label="Technique pathways">
    <div className="flow-toolbar">
      <div className="flow-legend">
        <span><Trophy size={15} aria-hidden="true" /> Submission</span>
        {!enabledOnly && <span><i aria-hidden="true" /> Academy off</span>}
      </div>
      <label><input type="checkbox" checked={enabledOnly} onChange={e => setFilter(e.target.checked)} /> Academy only</label>
      <label><input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} /> Full chart</label>
      <button type="button" className="ghost-button" onClick={onExplore}>Find a technique <ArrowDown size={15} aria-hidden="true" /></button>
    </div>
    <div className="flow-phases">
      {phases.map((title, i) => <div className="flow-phase" key={title}><small>Phase {i + 1}</small>{title}</div>)}
    </div>
    <div className="flow-chart">
      {lanes.map(lane => <div className="flow-lane" key={lane.hub}>
        <Connectors lane={lane} selected={selected} />
        <div className="flow-entries">
          {lane.entries.map(([role, edges]) => <div key={role} className="flow-entry">
            {roleButton(role)}
            <div className="flow-moves">{edges.map(technique)}</div>
          </div>)}
        </div>
        <ArrowDown className="flow-down" aria-hidden="true" size={21} />
        <div className="flow-outcome">
          {roleButton(lane.hub, true)}
          <div className="flow-exits">{lane.exits.map(technique)}</div>
        </div>
      </div>)}
      {!lanes.length && !showAll && <p>No common routes are enabled. Select Full chart to see every available route.</p>}
      {direct.length > 0 && <div className="flow-direct">
        <strong>Direct finishes and moves that hold position</strong>
        {direct.map(([from, edges]) => <div className="flow-lane" key={from}>
          {roleButton(from)}
          <ArrowRight size={18} aria-hidden="true" />
          <div className="flow-direct-options">{edges.map(technique)}</div>
        </div>)}
      </div>}
    </div>
    <p className="flow-hint">Select a position or technique to explore it below. <ArrowRight size={14} aria-hidden="true" /> Each arrow assumes a successful move.</p>
  </section>;
}

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { getArenaPositionLabel, getPositionForSide, resolveArenaOutcome } from '../arena/outcome.js';
import { allMoves, positionLabels } from '../data/curriculum.js';
import { samePositions } from '../moveAvailability.js';

const positions = Object.keys(positionLabels);
// Keep each controlling role beside its corresponding defensive role.
const pairs = (...ids) => ids.flatMap(id => [id, getPositionForSide(id, 'opponent')]);
const groups = [
  ['Neutral', ['standing', 'clinch', 'kneeling', 'scramble']],
  ['Standing holds', pairs('rear-clinch', 'standing-headlock-top')],
  ['Guard', pairs('guard-top', 'open-guard-top', 'half-guard-top', 'guard-side-top')],
  ['Ground control', pairs('mount-top', 'side-top', 'back-control', 'headlock-top', 'turtle-top')],
];
const other = positions.filter(id => !groups.some(([, ids]) => ids.includes(id)));
if (other.length) groups.push(['Other', other]);

const counters = {
  'haymaker-defense': 'basic-punch',
  'guillotine-defense': 'guillotine-choke',
};

export const endingLabel = id => id === 'hold' ? 'Keep current position' : getArenaPositionLabel(id);

// Preview the normal result for these starts, assuming a counter's required
// attack is present. Some techniques retain the role where they began.
function defaultEnding(move, selected, threat) {
  const starts = selected.length ? selected : move.starts;
  const lesson = { ...move, starts };
  const opposingMove = threat && { ...threat, starts: positions };
  const ends = starts.map(from => resolveArenaOutcome(from, lesson, 'fighter', { opposingMove }).position);
  if (ends.every((to, index) => to === starts[index])) return endingLabel('hold');
  return ends.every(to => to === ends[0]) ? endingLabel(ends[0]) : 'Varies by start';
}

export default function ArenaPositionEditor({ move, starts, end = '', enabled, disabled, onApply, onClose }) {
  const dialog = useRef(null);
  const initial = useRef({ starts, end });
  const [selected, setSelected] = useState(starts);
  const [ending, setEnding] = useState(end);
  const stale = initial.current.end !== end || !samePositions(initial.current.starts, starts);
  const threat = allMoves.find(item => item.id === counters[move.id]);

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  function toggle(id, checked) {
    setSelected(current => checked ? [...current, id] : current.filter(item => item !== id));
  }

  function apply() {
    onApply(move, selected, ending);
    dialog.current.close();
  }

  return (
    <dialog ref={dialog} className="position-editor" aria-label={`Arena positions for ${move.name}`}
      aria-describedby="position-help" onClose={onClose}>
      <header>
        <div>
          <strong>Arena positions</strong>
          <h2>{move.name}</h2>
        </div>
        <button type="button" aria-label="Close position editor" onClick={() => dialog.current.close()}>
          <X size={21} aria-hidden="true" />
        </button>
      </header>
      <div className="position-options">
        <div className="position-actions">
          <label htmlFor="position-end">Ending position</label>
          <button type="button" title="Restore default starting and ending positions"
            onClick={() => { setSelected(move.starts); setEnding(''); }}>Restore defaults</button>
        </div>
        <select id="position-end" value={ending} onChange={event => setEnding(event.target.value)}
          aria-describedby="position-help">
          <option value="">Default · {defaultEnding(move, selected, threat)}</option>
          <option value="hold">{endingLabel('hold')}</option>
          {groups.map(([name, ids]) => (
            <optgroup key={name} label={name}>
              {ids.map(id => <option key={id} value={id}>{endingLabel(id)}</option>)}
            </optgroup>
          ))}
        </select>
        <p id="position-help">Choose where the fighter ends up after a successful technique.
          {move.isSubmission && ' A successful submission still ends the match.'}</p>
        {!enabled && <p className="position-notice">Turn on the Arena switch for this move to appear in matches.</p>}
        <div className="position-actions">
          <strong>Starting positions</strong>
          <button type="button" onClick={() => setSelected(positions)}>Select all</button>
          <button type="button" onClick={() => setSelected([])}>Clear all</button>
        </div>
        {threat && <p>Requires the opponent to attempt {threat.name}.</p>}
        {groups.map(([name, ids]) => (
          <fieldset key={name}>
            <legend>{name}</legend>
            {ids.map(id => (
              <label key={id}>
                <input type="checkbox" value={id} checked={selected.includes(id)}
                  onChange={event => toggle(id, event.target.checked)} />
                {getArenaPositionLabel(id)}
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      <footer>
        <div role="status">
          {stale || disabled ? 'Settings changed. Close and reopen the editor.'
            : !selected.length ? 'No positions selected. This move will be unavailable in the Arena.'
            : `${selected.length} of ${positions.length} starts · ${ending ? endingLabel(ending) : 'Default ending'}`}
        </div>
        <button className="secondary-button" type="button" onClick={() => dialog.current.close()}>Cancel</button>
        <button className="primary-button" type="button" disabled={disabled || stale}
          onClick={apply}>Apply to draft</button>
      </footer>
    </dialog>
  );
}

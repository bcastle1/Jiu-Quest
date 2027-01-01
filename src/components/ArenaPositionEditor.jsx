import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { getArenaPositionLabel, getPositionForSide } from '../arena/outcome.js';
import { positionLabels } from '../data/curriculum.js';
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
  'haymaker-defense': 'Requires the opponent to throw a Straight Punch.',
  'guillotine-defense': 'Requires the opponent to attempt a Guillotine Choke.',
};

export default function ArenaPositionEditor({ move, starts, enabled, disabled, onApply, onClose }) {
  const dialog = useRef(null);
  const initial = useRef(starts);
  const [selected, setSelected] = useState(starts);
  const stale = !samePositions(initial.current, starts);

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  function toggle(id, checked) {
    setSelected(current => checked ? [...current, id] : current.filter(item => item !== id));
  }

  function apply() {
    onApply(move, selected);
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
        <p id="position-help">Choose where the fighter can start this technique. Training stays the same.
          {' '}{counters[move.id] ?? 'Unlock and counter rules still apply.'}</p>
        {!enabled && <p className="position-notice">Turn on the Arena switch for this move to appear in matches.</p>}
        <div className="position-actions">
          <button type="button" onClick={() => setSelected(positions)}>Select all</button>
          <button type="button" onClick={() => setSelected([])}>Clear all</button>
          <button type="button" onClick={() => setSelected(move.starts)}>Restore defaults</button>
        </div>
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
            : `${selected.length} of ${positions.length} selected · ${samePositions(selected, move.starts) ? 'Default' : 'Custom'}`}
        </div>
        <button className="secondary-button" type="button" onClick={() => dialog.current.close()}>Cancel</button>
        <button className="primary-button" type="button" disabled={disabled || stale}
          onClick={apply}>Apply to draft</button>
      </footer>
    </dialog>
  );
}

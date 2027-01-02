import { useEffect, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { getArenaPositionLabel, getPositionForSide, resolveArenaOutcome } from '../arena/outcome.js';
import { allMoves, positionLabels } from '../data/curriculum.js';
import { sameEndings, samePositions } from '../moveAvailability.js';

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

const endingOptions = <>
  <option value="hold">{endingLabel('hold')}</option>
  {groups.map(([name, ids]) => (
    <optgroup key={name} label={name}>
      {ids.map(id => <option key={id} value={id}>{endingLabel(id)}</option>)}
    </optgroup>
  ))}
</>;

// Preview the normal result for these starts, assuming a counter's required
// attack is present. Some techniques retain the role where they began.
function defaultEndings(move, selected, threat) {
  const starts = selected.length ? selected : move.starts;
  const lesson = { ...move, starts };
  const opposingMove = threat && { ...threat, starts: positions };
  const byStart = Object.fromEntries(starts.map(from =>
    [from, resolveArenaOutcome(from, lesson, 'fighter', { opposingMove }).position]));
  const first = byStart[starts[0]];
  const label = starts.every(from => byStart[from] === from) ? endingLabel('hold')
    : starts.every(from => byStart[from] === first) ? endingLabel(first) : 'Varies by start';
  return { byStart, label };
}

export default function ArenaPositionEditor({ move, starts, end = '', endsByStart = {}, enabled, disabled, onApply, onClose }) {
  const dialog = useRef(null);
  const initial = useRef({ starts, end, endsByStart });
  const [selected, setSelected] = useState(starts);
  const [ending, setEnding] = useState(end);
  const [overrides, setOverrides] = useState(endsByStart);
  const stale = initial.current.end !== end || !samePositions(initial.current.starts, starts)
    || !sameEndings(initial.current.endsByStart, endsByStart);
  const threat = allMoves.find(item => item.id === counters[move.id]);
  const defaults = defaultEndings(move, selected, threat);
  // Toggling a start off and back on keeps its unsaved choice. Applying the
  // draft removes any exceptions for starts that remain unchecked.
  const custom = selected.filter(id => overrides[id]);

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  function toggle(id, checked) {
    setSelected(current => checked ? [...current, id] : current.filter(item => item !== id));
  }

  function apply() {
    onApply(move, selected, ending, Object.fromEntries(custom.map(id => [id, overrides[id]])));
    dialog.current.close();
  }

  function startOption(id) {
    const checked = selected.includes(id);
    const from = getArenaPositionLabel(id);
    const fallback = ending === 'hold' ? id : ending || defaults.byStart[id];
    const inherited = checked ? 'Use default · ' + endingLabel(fallback) : '';
    return (
      <div key={id} className="position-start">
        <label>
          <input type="checkbox" value={id} checked={checked}
            onChange={event => toggle(id, event.target.checked)} />
          {from}
        </label>
        {checked && (
          <div className="start-ending" data-custom={Boolean(overrides[id])}>
            <span aria-hidden="true">{overrides[id] ? endingLabel(overrides[id]) : inherited}</span>
            <ChevronDown size={16} aria-hidden="true" />
            <select aria-label={'Ending from ' + from} data-ending-from={id} value={overrides[id] ?? ''}
              onChange={event => setOverrides({ ...overrides, [id]: event.target.value })}>
              <option value="">{inherited}</option>
              {endingOptions}
            </select>
          </div>
        )}
      </div>
    );
  }

  return (
    <dialog ref={dialog} className="position-editor" aria-label={`Academy positions for ${move.name}`}
      aria-describedby="position-help" onClose={onClose}>
      <header>
        <div>
          <strong>Academy positions</strong>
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
            onClick={() => { setSelected(move.starts); setEnding(''); setOverrides({}); }}>Restore defaults</button>
        </div>
        <select id="position-end" value={ending} onChange={event => setEnding(event.target.value)}
          aria-describedby="position-help">
          <option value="">Default · {defaults.label}</option>
          {endingOptions}
        </select>
        <p id="position-help">This ending applies to every start unless you choose a different one below.
          Select <strong>Use default</strong> to reset one start.
          {move.isSubmission && ' A successful submission still ends the match.'}</p>
        {move.category === 'strike' && selected.includes('standing') && <p className="position-notice">
          Every third strike a fighter lands from standing knocks the opponent into open guard, even with a custom ending.
        </p>}
        {!enabled && <p className="position-notice">Turn on the Academy switch for this move to appear in matches.</p>}
        <div className="position-actions">
          <strong>Starting positions</strong>
          <button type="button" onClick={() => setSelected(positions)}>Select all</button>
          <button type="button" onClick={() => setSelected([])}>Clear all</button>
        </div>
        {threat && <p>Requires the opponent to attempt {threat.name}.</p>}
        {groups.map(([name, ids]) => (
          <fieldset key={name}>
            <legend>{name}</legend>
            {ids.map(startOption)}
          </fieldset>
        ))}
      </div>
      <footer>
        <div role="status">
          {stale || disabled ? 'Settings changed. Close and reopen the editor.'
            : !selected.length ? 'No positions selected. This move will be unavailable in the Academy.'
            : `${selected.length} of ${positions.length} starts · ${custom.length
              ? `${custom.length} custom ${custom.length === 1 ? 'ending' : 'endings'}`
              : ending ? endingLabel(ending) : 'Default ending'}`}
        </div>
        <button className="secondary-button" type="button" onClick={() => dialog.current.close()}>Cancel</button>
        <button className="primary-button" type="button" disabled={disabled || stale}
          onClick={apply}>Apply to draft</button>
      </footer>
    </dialog>
  );
}

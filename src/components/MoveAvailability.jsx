import { useRef, useState } from 'react';
import ArenaMap from './ArenaMap.jsx';
import { adminMoveLabel } from '../arena/techniqueMap.js';
import ArenaPositionEditor, { endingLabel } from './ArenaPositionEditor.jsx';
import { Search, Video, VideoOff } from 'lucide-react';
import { allMoves, BELTS, beltColors, beltLabels } from '../data/curriculum.js';
import { hasArenaAnimation, hasRotoEdgeAnimation, moveSurfaces, isMoveVisible } from '../moveAvailability.js';
import '../game/moveAvailability.css';

const surfaceLabels = { training: 'Training', arena: 'Academy', insights: 'Insights' };
const animatedMoves = allMoves.filter(hasArenaAnimation);
const otherMoves = allMoves.filter(move => !hasArenaAnimation(move));
const adminMoves = [...animatedMoves, ...otherMoves];

function AnimationBadge({ move }) {
  const animated = hasArenaAnimation(move);
  const Icon = animated ? Video : VideoOff;
  return (
    <span className="move-animation" data-animated={animated}>
      <Icon size={15} aria-hidden="true" />
      {hasRotoEdgeAnimation(move) ? 'Animated' : animated ? 'Academy film' : 'No animation'}
    </span>
  );
}

export default function MoveAvailability({ availability, arenaStarts = {}, arenaEnds = {}, arenaEndsByStart = {},
  onChange, onPositionsChange, disabled, draft }) {
  const map = useRef(null);
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('');
  const [animation, setAnimation] = useState('');
  const query = search.trim().toLowerCase().replace(/\s+/g, ' ');
  const matches = adminMoves.filter((move) => {
    if (group && group !== move.belt) return false;
    if (animation && hasArenaAnimation(move) !== (animation === 'animated')) return false;
    return [move.name, move.id, move.category].some((field) =>
      field?.toLowerCase().replace(/\s+/g, ' ').includes(query),
    );
  });

  return (
    <>
      <ArenaMap ref={map} availability={availability} arenaStarts={arenaStarts} arenaEnds={arenaEnds}
        arenaEndsByStart={arenaEndsByStart} draft={draft} />
      <div>
        <div className="availability-heading">
          <h2 id="move-availability-title">Move availability</h2>
          <span><strong>{animatedMoves.length} with animation</strong> · {otherMoves.length} without</span>
        </div>
        <p>Moves with Training films are on by default in all three areas. Straight Punch and Low Kick are on by default only in Academy. Use Positions to choose where each move starts and set a different ending for each start. These rules apply to both fighters.</p>
      </div>
      <div className="availability-filters">
        <label>
          <Search size={17} aria-hidden="true" />
          <input type="search" aria-label="Search moves" placeholder="Search moves" value={search}
            onChange={(event) => setSearch(event.target.value)} />
        </label>
        <select aria-label="Filter moves by belt" value={group} onChange={(event) => setGroup(event.target.value)}>
          <option value="">All belts</option>
          {BELTS.map((belt) => <option key={belt} value={belt}>{beltLabels[belt]}</option>)}
        </select>
        <select aria-label="Filter moves by animation" value={animation} onChange={(event) => setAnimation(event.target.value)}>
          <option value="">All animation statuses</option>
          <option value="animated">Animated</option>
          <option value="none">No animation</option>
        </select>
      </div>
      <div className="availability-scroll" key={group + ':' + animation + ':' + query}>
        <table aria-label="Move availability">
          <thead>
            <tr>
              <th scope="col">Move<small>{matches.length} of {allMoves.length}</small></th>
              {moveSurfaces.map((surface) => (
                <th key={surface} scope="col">
                  {surfaceLabels[surface]}
                  <small>{matches.filter((move) => isMoveVisible(availability, move, surface)).length} on</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matches.map((move) => (
              <tr key={move.id}>
                <th scope="row">
                  <div className="availability-move">
                    <div>
                      <button type="button" className="trace-move" aria-label={`Show ${adminMoveLabel(move)} in technique flow chart`}
                        onClick={() => map.current.show(move)}>{move.name}</button>
                      <small>
                        <i style={{ background: beltColors[move.belt] }} aria-hidden="true" />
                        {beltLabels[move.belt]}<span> · {move.category}</span>
                      </small>
                      <button type="button" className="edit-positions" aria-haspopup="dialog"
                        aria-label={`Edit Academy positions for ${adminMoveLabel(move)}`}
                        aria-describedby={`position-count-${move.id}`}
                        data-position-editor={move.id} disabled={disabled}
                        onClick={event => setEditing({ move, trigger: event.currentTarget })}>
                        Positions
                        <span id={`position-count-${move.id}`}>
                          <b>{(arenaStarts[move.id] ?? move.starts).length}</b>
                          {arenaStarts[move.id] && <strong>Custom starts</strong>}
                          {arenaEnds[move.id] && <strong>Default · {endingLabel(arenaEnds[move.id])}</strong>}
                          {arenaEndsByStart[move.id] && <strong>Endings by start</strong>}
                        </span>
                      </button>
                    </div>
                    <AnimationBadge move={move} />
                  </div>
                </th>
                {moveSurfaces.map((surface) => {
                  const enabled = isMoveVisible(availability, move, surface);
                  return (
                    <td key={surface}>
                      <button type="button" role="switch" aria-label={`${adminMoveLabel(move)} in ${surfaceLabels[surface]}`}
                        aria-checked={enabled} disabled={disabled} onClick={() => onChange(move, surface, !enabled)}>
                        <i aria-hidden="true" />
                        <span aria-hidden="true">{enabled ? 'On' : 'Off'}</span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
            {!matches.length && (
              <tr><td colSpan={moveSurfaces.length + 1}>No moves match these filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {editing && (
        <ArenaPositionEditor move={editing.move} starts={arenaStarts[editing.move.id] ?? editing.move.starts}
          end={arenaEnds[editing.move.id]} endsByStart={arenaEndsByStart[editing.move.id]}
          enabled={isMoveVisible(availability, editing.move, 'arena')} disabled={disabled}
          onApply={onPositionsChange} onClose={() => { setEditing(null); editing.trigger.focus(); }} />
      )}
    </>
  );
}

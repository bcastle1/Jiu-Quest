import { useState } from 'react';
import { Search } from 'lucide-react';
import { BELTS, beltColors, beltLabels } from '../data/curriculum.js';
import { availabilityCatalog, hasRotoEdgeAnimation, moveSurfaces, isMoveVisible } from '../moveAvailability.js';
import '../game/moveAvailability.css';

const surfaceLabels = { training: 'Training', arena: 'Arena', insights: 'Insights' };
const supports = (move, surface) => !move.study || surface === 'training';

export default function MoveAvailability({ availability, onChange, controls, disabled }) {
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('');
  const [animation, setAnimation] = useState('');
  const query = search.trim().toLowerCase().replace(/\s+/g, ' ');
  const matches = availabilityCatalog.filter((move) => {
    if (group && group !== (move.study ? 'study' : move.belt)) return false;
    if (animation && hasRotoEdgeAnimation(move) !== (animation === 'rotoedge')) return false;
    return [move.name, move.id, move.category].some((field) =>
      field?.toLowerCase().replace(/\s+/g, ' ').includes(query),
    );
  });

  return (
    <section className="panel move-availability" aria-labelledby="move-availability-title">
      <div>
        <h2 id="move-availability-title">Move availability</h2>
        <p>Only moves with RotoEdge animations are on by default. Published changes apply to all visitors. Player progress and Arena unlock rules stay the same.</p>
      </div>
      {controls}
      <div className="availability-filters">
        <label>
          <Search size={17} aria-hidden="true" />
          <input type="search" aria-label="Search moves" placeholder="Search moves" value={search}
            onChange={(event) => setSearch(event.target.value)} />
        </label>
        <select aria-label="Filter moves by belt" value={group} onChange={(event) => setGroup(event.target.value)}>
          <option value="">All belts</option>
          {BELTS.map((belt) => <option key={belt} value={belt}>{beltLabels[belt]}</option>)}
          <option value="study">3D study</option>
        </select>
        <select aria-label="Filter moves by animation" value={animation} onChange={(event) => setAnimation(event.target.value)}>
          <option value="">All animation statuses</option>
          <option value="rotoedge">RotoEdge</option>
          <option value="none">No RotoEdge animation</option>
        </select>
      </div>
      <div className="availability-scroll" key={group + ':' + animation + ':' + query}>
        <table aria-label="Move availability">
          <thead>
            <tr>
              <th scope="col">Move<small>{matches.length} of {availabilityCatalog.length}</small></th>
              {moveSurfaces.map((surface) => (
                <th key={surface} scope="col">
                  {surfaceLabels[surface]}
                  <small>{matches.filter((move) => supports(move, surface) && isMoveVisible(availability, move, surface)).length} on</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matches.map((move) => (
              <tr key={move.id}>
                <th scope="row">
                  {move.name}
                  <small>
                    {move.study ? 'Extra 3D study' : (
                      <>
                        <i style={{ background: beltColors[move.belt] }} aria-hidden="true" />
                        {beltLabels[move.belt]}<span> · {move.category}</span>
                      </>
                    )}
                    {hasRotoEdgeAnimation(move) && <b>RotoEdge</b>}
                  </small>
                </th>
                {moveSurfaces.map((surface) => {
                  if (!supports(move, surface)) {
                    return <td key={surface}><span aria-hidden="true">—</span><span className="sr-only">Training only</span></td>;
                  }
                  const enabled = isMoveVisible(availability, move, surface);
                  return (
                    <td key={surface}>
                      <button type="button" role="switch" aria-label={`${move.name} in ${surfaceLabels[surface]}`}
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
    </section>
  );
}

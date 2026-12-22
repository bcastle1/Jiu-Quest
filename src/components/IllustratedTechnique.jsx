import { createArenaState } from '../arena/outcome.js';
import { techniqueReference } from '../arena/techniqueReference.js';
import GrapplingSnapshotStage from './GrapplingSnapshotStage.jsx';

export default function IllustratedTechnique({ move, result, state, ...cast }) {
  const side = result?.actorIsPlayer === false ? 'opponent' : 'fighter';
  // A throw can settle in mount even though the reference belongs on the feet.
  const start = result?.startedFrom ? createArenaState(result.startedFrom, side) : state;
  const pose = techniqueReference(move.id, side, start);
  return <GrapplingSnapshotStage {...cast} result={result} state={pose} techniqueName={move.name} unrealStills={false} />;
}

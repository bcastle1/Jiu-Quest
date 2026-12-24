import { techniqueReference } from '../arena/techniqueReference.js';
import GrapplingSnapshotStage from './GrapplingSnapshotStage.jsx';

// Training illustrates the setup. The Arena renders its settled state directly.
export default function IllustratedTechnique({ move, state, ...cast }) {
  const pose = techniqueReference(move.id, 'fighter', state);
  return <GrapplingSnapshotStage {...cast} state={pose} techniqueName={move.name} unrealStills={false} />;
}

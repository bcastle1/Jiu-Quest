import { getArenaSnapshot } from '../arena/outcome.js';
import { stanceLoop } from '../unreal/stances.js';
import GrapplingSnapshotStage from './GrapplingSnapshotStage.jsx';
import StandingPair from './StandingPair.jsx';

export default function TrainingPositionReference(props) {
  const reference = <GrapplingSnapshotStage {...props} />;
  const snapshot = getArenaSnapshot(props.state);
  const snapshotsOnly = new URLSearchParams(window.location.search).get('engine') === 'snapshot';
  if (snapshotsOnly || snapshot.key !== 'standing' || snapshot.family !== 'standing') return reference;
  const stance = stanceLoop(props.fighter?.stance, props.opponent?.stance);
  return <StandingPair moveId={stance.moveId} performerSide={stance.performerSide} mirrored={stance.mirrored}
    opponentMoveId={stance.opponentMoveId} opponentPerformerSide={stance.opponentPerformerSide}
    fighter={props.fighter} opponent={props.opponent} fighterBelt={props.fighterBelt} opponentBelt={props.opponentBelt}
    compact fallback={reference} />;
}

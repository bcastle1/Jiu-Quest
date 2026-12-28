import { useState } from 'react';
import { getArenaSnapshot } from '../arena/outcome.js';
import { stanceLoop } from '../unreal/stances.js';
import GrapplingSnapshotStage from './GrapplingSnapshotStage.jsx';
import StandingPair from './StandingPair.jsx';

export default function TrainingPositionReference(props) {
  const [still, setStill] = useState(false);
  const reference = <GrapplingSnapshotStage {...props} standingCast />;
  const snapshot = getArenaSnapshot(props.state);
  const snapshotsOnly = new URLSearchParams(window.location.search).get('engine') === 'snapshot';
  if (snapshotsOnly || snapshot.key !== 'standing' || snapshot.family !== 'standing') return reference;
  const stance = stanceLoop(props.fighter?.stance, props.opponent?.stance);
  return <>
    <div className="segmented mat-view-toggle" role="group" aria-label="Standing view">
      <button type="button" aria-pressed={still} className={still ? 'active' : undefined} onClick={() => setStill(true)}>Your fighters</button>
      <button type="button" aria-pressed={!still} className={still ? undefined : 'active'} onClick={() => setStill(false)}>Stance animation</button>
    </div>
    {still ? reference : <StandingPair moveId={stance.moveId} performerSide={stance.performerSide} mirrored={stance.mirrored} opponentMoveId={stance.opponentMoveId} opponentPerformerSide={stance.opponentPerformerSide}
      fighter={props.fighter} opponent={props.opponent} fighterBelt={props.fighterBelt} opponentBelt={props.opponentBelt}
      compact fallback={reference} />}
  </>;
}

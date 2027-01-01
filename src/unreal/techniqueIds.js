// The Unreal clip id of a curriculum technique: the folder its clip files are
// published in (<clip id>/<performer>-<camera>.mp4) and the `moveId` its clips
// carry in the clip list. Every curriculum technique has one, so every
// technique can take clips. Pure: the Unity move table is the only import, and
// nothing here reads the curriculum.
//
//   - A technique Unity animates keeps the id Unity gave it:
//     'double-leg-takedown' is 'double_leg'.
//   - Every other technique is its curriculum id with each '-' written as '_':
//     'americana-armlock' is 'americana_armlock', 'headlock-escape-2' is
//     'headlock_escape_2'.
//
// Having a clip id does not mean a clip exists. What is shown is still decided
// by the picture rule (./techniquePicture.js) from the published clip list.
import { resolveUnityMove } from '../unity/bridge.js';

// Null for anything that is not a non-empty string.
export function unrealClipMoveId(curriculumMoveId) {
  if (typeof curriculumMoveId !== 'string' || curriculumMoveId === '') return null;
  return resolveUnityMove(curriculumMoveId) ?? curriculumMoveId.replaceAll('-', '_');
}

// The position a technique's clips are rendered from, its clip start: the first
// of the positions it starts in (`move.starts[0]`). Null when the move names no
// start.
export function unrealClipStart(move) {
  const start = Array.isArray(move?.starts) ? move.starts[0] : undefined;
  return typeof start === 'string' && start !== '' ? start : null;
}

// An Arena exchange can include the setup for the filmed hold. Other
// alternate starts still use the position picture.
export function isArenaClipStart(move, position) {
  const start = unrealClipStart(move);
  return start !== null && (position === start ||
    (typeof position === 'string' && position === move.arenaSetupFrom && move.starts.includes(position)));
}

// The result records the actual start from the winner's perspective.
export function resolveArenaClipPlayback(result) {
  if (result?.animationSucceeded !== true || typeof result.actorIsPlayer !== 'boolean') return null;
  if (!isArenaClipStart(result.move, result.startedFrom)) return null;
  const clipMoveId = unrealClipMoveId(result.move?.id);
  return clipMoveId === null ? null : { clipMoveId, performerSide: result.actorIsPlayer ? 'fighter' : 'opponent' };
}

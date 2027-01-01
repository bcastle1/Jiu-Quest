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

// Films are rendered from the first curriculum position, independent of the
// roles selected for the Arena. Null when the move names no start.
export function unrealClipStart(move) {
  const starts = move?.lessonStarts ?? move?.starts;
  const start = Array.isArray(starts) ? starts[0] : undefined;
  return typeof start === 'string' && start !== '' ? start : null;
}

// Admin-added starts use the lesson film as a setup, like the built-in
// setup routes. Other curriculum alternatives retain the position picture.
export function isArenaClipStart(move, position) {
  const start = unrealClipStart(move);
  if (start === null || typeof position !== 'string' || !move.starts.includes(position)) return false;
  return position === start || position === move.arenaSetupFrom
    || Boolean(move.lessonStarts && !move.lessonStarts.includes(position));
}

// Both strikes have a complete take for a third hit, from stance to open guard.
export function arenaStrikeSlug({ move, startedFrom, knockdown }) {
  if (startedFrom !== 'standing' || move?.category !== 'strike') return null;
  if (move.id === 'basic-punch') return knockdown ? 'right-rib-knockdown' : 'right-rib-punch';
  if (move.id === 'basic-kick') return knockdown ? 'front-kick-knockdown' : 'front-kick';
  return null;
}

// The result records the actual start from the winner's perspective.
export function resolveArenaClipPlayback(result) {
  if (result?.animationSucceeded !== true || typeof result.actorIsPlayer !== 'boolean') return null;
  if (!isArenaClipStart(result.move, result.startedFrom)) return null;
  const clipMoveId = unrealClipMoveId(result.move?.id);
  return clipMoveId === null ? null : { clipMoveId, performerSide: result.actorIsPlayer ? 'fighter' : 'opponent' };
}

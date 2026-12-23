import { allMoves, trainingStartPositions } from '../data/curriculum.js';
import { createArenaState, getPositionForSide, isArenaCounterApplicable, resolveArenaOutcome } from '../arena/outcome.js';
import { unrealClipMoveId } from './techniqueIds.js';
import { createTechniquePictureRule } from './techniquePictureRule.js';

export { TECHNIQUE_PERFORMERS, TECHNIQUE_OPENING_CAMERA, OWNER_PUBLISHED_DRAFT, isOwnerPublishedDraft } from './techniquePictureRule.js';

// Consider every switch enabled and every belt unlocked. A black-belt rival
// can use all full techniques, plus the white-belt basics. Only wins from the
// first listed start play that technique's clip. The other starts can still
// lead to new positions. A position is always relative to the player.
export function fighterOnlyClipIds(moves, positionStarts) {
  const positions = new Set(['standing', 'kneeling', ...positionStarts]);
  const known = moves.filter(move => move.belt === 'white' || !move.preview);
  const rivalClips = new Set();
  for (const position of positions) {
    const state = createArenaState(position);
    const rivalAt = getPositionForSide(state, 'opponent');
    const replies = known.filter(move => move.starts.includes(rivalAt));
    for (const move of moves) {
      if (!move.starts.includes(position)) continue;
      for (const reply of replies) {
        if (!isArenaCounterApplicable(reply, state, move, 'opponent')) continue;
        if (reply.starts[0] === rivalAt) rivalClips.add(reply.id);
        positions.add(resolveArenaOutcome(state, reply, 'opponent', { opposingMove: move }).position);
        positions.add(resolveArenaOutcome(state, move, 'fighter', { opposingMove: reply }).position);
      }
    }
  }
  return Object.freeze(moves.filter(move => !rivalClips.has(move.id)).map(move => unrealClipMoveId(move.id)));
}

export const FIGHTER_ONLY_CLIP_IDS = fighterOnlyClipIds(allMoves, trainingStartPositions);
export const { techniqueClipPerformers, techniqueClipReady, chooseTechniquePicture, techniqueMoves } =
  createTechniquePictureRule(FIGHTER_ONLY_CLIP_IDS);

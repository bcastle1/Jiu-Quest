import { allMoves } from './data/curriculum.js';
import studies from './unreal/techniqueStudies.json' with { type: 'json' };
import mountedStudy from './unreal/mountedStudy.json' with { type: 'json' };

// These two published manifests are the paired RotoEdge library. Legacy Unity
// animations and illustrations have no bearing on the default move list.
const animatedMoves = new Set(studies.map(study => study.slug));
if (mountedStudy.length) animatedMoves.add('straight-armlock-mount');

export function hasRotoEdgeAnimation(move) {
  return animatedMoves.has(move.id);
}

export const hipTossStudy = { id: 'hip-toss', name: 'Hip Toss', study: true };
export const availabilityCatalog = [...allMoves, hipTossStudy];
export const moveSurfaces = ['training', 'arena', 'insights'];

export function isMoveVisible(availability, move, surface) {
  if (move.study && surface !== 'training') return false;
  const value = availability?.[move.id]?.[surface];
  return typeof value === 'boolean' ? value : hasRotoEdgeAnimation(move);
}

// Publish only differences from the curriculum so new moves retain their defaults.
export function updateAvailability(availability, move, surface, enabled) {
  const next = { ...availability };
  const row = { ...next[move.id] };
  if (enabled === isMoveVisible({}, move, surface)) delete row[surface];
  else row[surface] = enabled;
  if (Object.keys(row).length) next[move.id] = row;
  else delete next[move.id];
  return next;
}

export function preferredTechnique(trainingMoves, id, belt) {
  return trainingMoves.find(move => move.id === id)
    ?? trainingMoves.find(move => move.belt === belt)
    ?? trainingMoves[0];
}

export function visibleBlueProgress(fighter, insightsMoves) {
  const blue = insightsMoves.filter(move => move.belt === 'blue' && !move.preview);
  const learned = blue.filter(move => (fighter.progress?.[move.id] ?? 0) >= 5).length;
  return { learned, total: blue.length, percent: blue.length ? 100 * learned / blue.length : 0 };
}

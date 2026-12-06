import { standingMotionShots } from './standingMotion.data.js';

const byKey = new Map(standingMotionShots.map(shot => [
  [shot.moveId,shot.performerSide,shot.camera].join('/'), shot,
]));

export function findStandingMotion(moveId, performerSide, camera) {
  return byKey.get([moveId,performerSide,camera].join('/')) ?? null;
}

export function standingMotionViews(moveId, performerSide) {
  return ['side','front'].map(camera => findStandingMotion(moveId,performerSide,camera)).filter(Boolean);
}

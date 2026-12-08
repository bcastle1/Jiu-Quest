import { hasFeminineBody } from './athleteBody.js';

export const FACIAL_HAIR_STYLES = Object.freeze([
  { id: 'none', label: 'Clean-shaven' },
  { id: 'stubble', label: 'Stubble' },
  { id: 'moustache', label: 'Moustache' },
  { id: 'goatee', label: 'Goatee' },
  { id: 'short-beard', label: 'Short beard' },
]);

export function selectedFacialHair(fighter) {
  if (fighter?.look === 'classic' || hasFeminineBody(fighter?.athleteFace)) return null;
  const style = fighter?.athleteFacialHair;
  return FACIAL_HAIR_STYLES.some(option => option.id === style) ? style : null;
}

export function classicFacialHair(fighter) {
  if (fighter?.look === 'unreal') return selectedFacialHair(fighter);
  if (fighter?.gender === 'girl') return null;
  return FACIAL_HAIR_STYLES.some(option => option.id === fighter?.classicFacialHair) ? fighter.classicFacialHair : null;
}

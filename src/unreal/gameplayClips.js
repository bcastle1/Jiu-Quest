import { animationSkinTone } from './animationCast.js';
import { studyPair } from './studyCast.js';
import { unrealClipViews } from './techniqueClips.js';
import { unrealClipMoveId } from './techniqueIds.js';
import filmMedia from './straightArmLockFilm.json' with { type: 'json' };
import mountedStudy from './mountedStudy.json' with { type: 'json' };
import studyMedia from './techniqueStudies.json' with { type: 'json' };

import viewerFiles from '../../unreal/ArmbarWeb/pages.json' with { type: 'json' };

const viewerMB = Math.ceil(Object.values(viewerFiles).reduce((sum, file) => sum + file.bytes, 0) / 1_000_000);

export const STRAIGHT_ARM_LOCK_CLIP_ID = 'straight_armlock_mount';

const viewerUrl = (slug, performerSide) => `/armbar/?technique=${slug}&performer=${performerSide}`;

const jackets = new Map([
  ['f8fbff', 'white'], ['112a58', 'navy'], ['151922', 'black'], ['7f8794', 'gray'],
  ['b61f2b', 'red'], ['7d52ff', 'purple'], ['1d7d68', 'green'],
]);

function appearance(fighter, opponent) {
  if (new URLSearchParams(globalThis.location?.search).get('studies') === 'off') return null;
  const pair = studyPair(fighter, opponent);
  const [player, rival] = pair.map(spec => {
    const fields = spec.split('.');
    const jacket = fields[8];
    return { gi: jackets.get(jacket) ?? 'custom', swatch: '#' + jacket, skin: '#' + fields[6] };
  });
  const recolor = player.skin !== animationSkinTone('original') || rival.skin !== animationSkinTone('tuya');
  return { pair, recolor, fragment: '#cast=' + pair.join('~'), fighter: player, opponent: rival };
}

const loadPlayer = () => import('./studyPlayer.js');

// Only the original frames match the registered face tracks in studies=off.
const registeredFilms = filmMedia.map((media) => Object.freeze({
  ...media, slug: 'straight-armlock-mount',
  moveId: STRAIGHT_ARM_LOCK_CLIP_ID,
  kind: 'film',
  camera: 'film',
  loops: false,
  viewerMB, viewer: viewerUrl('straight-armlock-mount', media.performerSide),
  video: `/assets/unreal-films/straight-armlock/${media.performerSide}-${media.sha256.slice(0, 12)}.mp4`,
  poster: `/assets/unreal-films/straight-armlock/${media.performerSide}-${media.posterSha256.slice(0, 12)}.webp`,
}));

// These renders are both the skinned scene's playback clocks and its fallback
// when the device cannot draw the selected cast.
function studyTake(slug, moveId, media, poster = true) {
  const path = `/assets/unreal-studies/${slug}-${media.performerSide}`;
  return Object.freeze({
    ...media, slug, appearance, loadPlayer, moveId, durationSeconds: media.frames / media.fps,
    kind: 'film', camera: 'film', loops: false,
    skinTrack: { name: `study-${slug}-${media.performerSide}` },
    video: `${path}.mp4`, poster: poster ? `${path}.webp` : undefined,
    viewerMB, viewer: viewerUrl(slug, media.performerSide),
  });
}

// Resolve the curriculum id exactly once. Some engine ids are shortened (e.g.
// double_leg). No fuzzy matching between similar attacks, defenses or positions.
const studies = new Map(studyMedia.map(({ slug, fps, frames, width, height, poster }) => {
  const moveId = unrealClipMoveId(slug);
  const takes = ['fighter', 'opponent'].map(performerSide =>
    studyTake(slug, moveId, { performerSide, fps, frames, width, height }, poster));
  return [moveId, takes];
}));
studies.set(STRAIGHT_ARM_LOCK_CLIP_ID, mountedStudy.map(media =>
  studyTake('straight-armlock-mount', STRAIGHT_ARM_LOCK_CLIP_ID, media)));

// This paired RotoEdge library also defines the initial move switches. Explicit
// renderer previews cannot add legacy footage to the default catalog.
export function hasRotoEdgeAnimation(move) {
  return Boolean(studies.get(unrealClipMoveId(move.id))?.length);
}

// Explicit renderer previews keep access to the original transport and art.
// Normal play uses only fitted films, with an illustration for every other move.
export function usesIllustrations(search = globalThis.location?.search) {
  const params = new URLSearchParams(search);
  return params.get('studies') !== 'off' && params.get('preview') !== 'unity'
    && !['unity', 'snapshot'].includes(params.get('engine'))
    && !(params.get('engine') === 'unreal' && import.meta.env?.DEV);
}
export function gameplayClipViews(moveId, performerSide = 'fighter', search = globalThis.location?.search) {
  const takes = new URLSearchParams(search).get('studies') === 'off'
    ? (moveId === STRAIGHT_ARM_LOCK_CLIP_ID ? registeredFilms : null)
    : studies.get(moveId);
  if (takes) {
    return takes.filter((clip) => clip.performerSide === performerSide);
  }
  return usesIllustrations(search) ? [] : unrealClipViews(moveId, performerSide);
}

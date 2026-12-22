import { unrealClipViews } from './techniqueClips.js';
import { unrealClipMoveId } from './techniqueIds.js';
import filmMedia from './straightArmLockFilm.json' with { type: 'json' };
import studyMedia from './techniqueStudies.json' with { type: 'json' };

import viewerFiles from '../../unreal/ArmbarWeb/pages.json' with { type: 'json' };

const viewerMB = Math.ceil(Object.values(viewerFiles).reduce((sum, file) => sum + file.bytes, 0) / 1_000_000);

export const STRAIGHT_ARM_LOCK_CLIP_ID = 'straight_armlock_mount';

const viewerUrl = (slug, performerSide) => `/armbar/?technique=${slug}&performer=${performerSide}`;

// Both takes use Rotoedge’s paired motion. The winning athlete wears white in
// the fighter take and navy in the opponent take. The publisher gives each
// video and its first-frame poster a content-addressed URL.
const films = filmMedia.map((media) => Object.freeze({
  ...media,
  moveId: STRAIGHT_ARM_LOCK_CLIP_ID,
  kind: 'film',
  camera: 'film',
  loops: false,
  viewerMB, viewer: viewerUrl('straight-armlock-mount', media.performerSide),
  video: `/assets/unreal-films/straight-armlock/${media.performerSide}-${media.sha256.slice(0, 12)}.mp4`,
  poster: `/assets/unreal-films/straight-armlock/${media.performerSide}-${media.posterSha256.slice(0, 12)}.webp`,
}));

// Resolve the curriculum id exactly once. Some engine ids are shortened (e.g.
// double_leg). No fuzzy matching between similar attacks, defenses or positions.
const studies = new Map(studyMedia.map(({ slug, fps, frames, width, height, poster }) => {
  const moveId = unrealClipMoveId(slug);
  const takes = ['fighter', 'opponent'].map((performerSide) => {
    const path = `/assets/unreal-studies/${slug}-${performerSide}`;
    return Object.freeze({
      moveId, performerSide, fps, frames, width, height, durationSeconds: frames / fps,
      kind: 'film', camera: 'film', loops: false,
      video: `${path}.mp4`, poster: poster ? `${path}.webp` : undefined,
      viewerMB, viewer: viewerUrl(slug, performerSide),
    });
  });
  return [moveId, takes];
}));

// ?studies=off keeps the original clips and position references available.
export function gameplayClipViews(moveId, performerSide = 'fighter', search = globalThis.location?.search) {
  if (moveId === STRAIGHT_ARM_LOCK_CLIP_ID) {
    return films.filter((clip) => clip.performerSide === performerSide);
  }
  const takes = studies.get(moveId);
  if (takes && new URLSearchParams(search).get('studies') !== 'off') {
    return takes.filter((clip) => clip.performerSide === performerSide);
  }
  return unrealClipViews(moveId, performerSide);
}

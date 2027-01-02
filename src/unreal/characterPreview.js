// Pinned media from the standalone Unreal character gallery.
export const UNREAL_PREVIEW_ASSET_ROOT = '/assets/unreal-preview';
export const UNREAL_PREVIEW_PATH = '/?preview=unreal';

export const UNREAL_CHARACTER_RENDERS = Object.freeze([
  Object.freeze({
    id: 'white-gi',
    file: 'side-idle.png',
    label: 'White gi',
    title: 'White gi, standing',
    caption: 'Full body from the side in a white gi with a black belt.',
    alt: 'Unreal Engine capture of a barefoot athlete standing side-on in a white gi and black belt on a dark mat.',
    width: 1018,
    height: 556,
    bytes: 219286,
    sha256: 'b8adb4a28120e83e7b8ecaa99173bdea8b5929e08561cdd428908d97e8ca3975',
  }),
  Object.freeze({
    id: 'close-up',
    file: 'focus-idle.png',
    label: 'Close-up',
    title: 'Face, hair and collar',
    caption: 'Head and shoulders, showing the face, the hair and the gi collar.',
    alt: 'Unreal Engine close-up capture of the face, short dark hair and white gi collar of the same athlete.',
    width: 1018,
    height: 556,
    bytes: 197274,
    sha256: 'eed2221835298b9faf82d7dbabdb79ebf44b4d7ede036ec605edef075ee0e22a',
  }),
  Object.freeze({
    id: 'navy-gi-walk',
    file: 'side-walk.png',
    label: 'Navy gi, walking',
    title: 'Navy gi, mid-stride',
    caption: 'Captured during the walk animation in a navy gi with a black belt.',
    alt: 'Unreal Engine capture of the athlete walking side-on in a navy gi and black belt on a dark mat.',
    width: 1018,
    height: 556,
    bytes: 210373,
    sha256: 'b43ccbd774426b0923e2ed2f31ab71c405bf052abf63dac1a3439fe113397b10',
  }),
  Object.freeze({
    id: 'forearm-study',
    file: 'forearm-study.webp',
    label: 'Forearm study',
    title: 'Two-character forearm study',
    caption: 'A moving camera shows the hands and sleeves of two standing characters posed in Maya and rendered in Unreal Engine.',
    alt: 'Unreal Engine close-up capture of a white-gi character holding the bare forearm of a second character in a blue gi.',
    width: 2048,
    height: 1536,
    bytes: 2846186,
    sha256: '377c17e014b5471073c435799a99e76f8d8661e18a24c7ee6cc0a987b4837c04',
    thumbnail: Object.freeze({
      file: 'forearm-study-thumb.webp', width: 320, height: 240,
      bytes: 9280, sha256: '974c5ee6c4fc3c8683537aead12919a7e9c445657be1a86dbede28327f679456',
    }),
    video: Object.freeze({
      file: 'forearm-study.mp4', width: 1440, height: 1080, duration: 3,
      bytes: 4068586, sha256: 'a1617151632e87014c5683d768785388f73a16b989de9120cef33a5d629a03f2',
    }),
  }),
]);

// Status for the character gallery and the separate in-game renderer.
export const UNREAL_PREVIEW_SHOWN = Object.freeze([
  'The new athlete, with face and hair detail',
  'White and navy gi',
  'Standing and walking poses',
  'A two-character studio study',
]);

export const UNREAL_PREVIEW_AHEAD = Object.freeze([
  'Paired grappling movement for two fighters',
  'Live Unreal gameplay streamed to your browser',
  'Unreal technique animations in Academy and Training',
]);

export function unrealRenderUrl(render) {
  return `${UNREAL_PREVIEW_ASSET_ROOT}/${render.file}`;
}

export function findUnrealRender(id) {
  return UNREAL_CHARACTER_RENDERS.find((render) => render.id === id) ?? UNREAL_CHARACTER_RENDERS[0];
}

// Standalone pages that never mount the game or touch saved progress.
export function resolvePreviewPage(search = '') {
  const value = new URLSearchParams(search).get('preview');
  return value === 'unity' || value === 'unreal' ? value : null;
}

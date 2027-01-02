import { profileHeadViews } from '../../../src/unreal/profileStudio.js';
import { studioLook } from '../../../src/unreal/profileTake.js';
import { applyProfileVertices } from '../../../src/unreal/profileVertices.js';
import { viewerProfiles } from '../../../src/unreal/viewerProfiles.js';

// This standalone page is built before Vite knows the Pages revision.
// Use the same pinned camera sheets as Profile on the published site.
async function publishedRevision() {
  if (!['jiuquest.com', 'www.jiuquest.com'].includes(location.hostname)) return '';
  const response = await fetch('/release.json', { cache: 'no-store', credentials: 'omit' });
  if (!response.ok) throw new Error('Release unavailable');
  const { commit } = await response.json();
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Invalid release');
  return commit;
}

const profiles = viewerProfiles(window.jqProfilePair, location.hash);
const portraits = [];
const mapped = ['-', '-'];
const revision = publishedRevision();
const controller = new AbortController();
window.addEventListener('pagehide', () => controller.abort(), { once: true });

// The engine waits for ueShellReady for up to three seconds before assembling
// the cast. A missing pass leaves only its own fighter on the packaged mesh.
window.ueShellReady = Promise.allSettled(profiles.map(async (fighter, side) => {
  const source = await revision;
  if (!fighter) return;
  const { canvas, id, crown } = await profileHeadViews(fighter, studioLook(fighter), controller.signal, source);
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  portraits[side] = { pixels, id, crown };
}));

// Called synchronously while Unreal owns the contiguous rest vertices.
// Keep no pointer into the Wasm heap once Dress resumes.
window.jqProfileVertices = (vertices, side, face, groom) => {
  const portrait = portraits[side];
  if (!portrait || portrait.id !== face.replace(/^shaved-/, '')) return;
  const count = applyProfileVertices(vertices, portrait, groom);
  if (!groom && count) {
    mapped[side] = portrait.id;
    document.getElementById('canvas').dataset.profileHeads = mapped.join('|');
  }
};

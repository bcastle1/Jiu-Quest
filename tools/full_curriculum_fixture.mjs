import { allMoves } from '../src/data/curriculum.js';

// The renderer and input suites also exercise moves that an admin must now
// enable. This fixture never contacts the settings service. The separate
// move-availability browser suite starts with the published defaults.
export async function enableFullCurriculum(context, { arena } = {}) {
  const availability = Object.fromEntries(allMoves.map(({ id, type }) => [
    id, { arena: !arena || arena.includes(id), training: type !== 'basic', insights: type !== 'basic' },
  ]));
  await context.addInitScript(settings => { window.__jqMoveAvailabilityForTests = settings; }, availability);
}

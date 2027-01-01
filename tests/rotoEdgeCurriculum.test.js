import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';

// Supply the next packed manifest to the same modules the published game uses.
// No media files or changes to a player's storage are needed for the fixture.
test('one animation batch creates a new scored move, graduates a preview and enables a guide lesson', async t => {
  const manifest = new URL('../src/unreal/techniqueStudies.json', import.meta.url);
  const rows = JSON.parse(readFileSync(manifest, 'utf8'));
  const guide = 'establish-clinch';
  const advanced = 'brown-knee-cut';
  const fresh = 'test-cross-pass';
  const row = { frames: 123, fps: 24, width: 1280, height: 720, poster: true, styled: true };
  const fixture = [
    ...rows.filter(item => ![guide, advanced].includes(item.slug)),
    { ...row, slug: guide, title: 'Clinch' },
    { ...row, slug: advanced, title: 'Knee Cut' },
    { ...row, slug: fresh, title: 'Test Cross Pass', technique: {
      category: 'pass', weight: 75, starts: ['guard-top'], endsIn: 'side-top',
      scenario: 'Start above the guard.', steps: ['First', ['Second', ' step'], 'Third'],
    } },
  ];
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url === manifest.href) return { format: 'json', source: JSON.stringify(fixture), shortCircuit: true };
      return nextLoad(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { allMoves, moves, trainingStartPositions, blueBeltPositionGroups } = await import('../src/data/curriculum.js');
  const { groupTechniques } = await import('../src/data/techniqueSteps.js');
  const { moveSurfaces, isMoveVisible, updateAvailability, visibleBlueProgress } = await import('../src/moveAvailability.js');
  const { getTrainingTotals, isMoveUnlocked } = await import('../src/storage.js');
  const { resolveArenaOutcome, getPositionForSide } = await import('../src/arena/outcome.js');
  const { resolveArenaClipPlayback } = await import('../src/unreal/techniqueIds.js');
  const { gameplayClipViews } = await import('../src/unreal/gameplayClips.js');
  const byId = id => allMoves.find(move => move.id === id);
  for (const id of [guide, advanced, fresh]) {
    assert.equal(allMoves.filter(move => move.id === id).length, 1);
    const move = byId(id);
    assert.ok(!move.preview);
    assert.doesNotMatch(JSON.stringify(move), /coming soon|preview technique|shadow preview/i);
    assert.ok(trainingStartPositions.includes(move.starts[0]));
    const groups = groupTechniques(moves.filter(other => other.belt === move.belt), blueBeltPositionGroups);
    assert.equal(groups.flatMap(group => group.moves).filter(other => other.id === id).length, 1);
    for (const section of moveSurfaces) assert.equal(isMoveVisible({}, move, section), true);
    const hidden = updateAvailability({}, move, 'arena', false);
    assert.equal(isMoveVisible(hidden, move, 'arena'), false);
    assert.equal(isMoveVisible(hidden, move, 'insights'), true);
    assert.equal(isMoveUnlocked({ progress: { [id]: 4 }, watchedTechniques: [id] }, move), false);
    assert.equal(isMoveUnlocked({ progress: { [id]: 5 } }, move), false);
    assert.equal(isMoveUnlocked({ progress: { [id]: 5 }, watchedTechniques: [id] }, move), true);
    for (const actorIsPlayer of [true, false]) {
      const result = { animationSucceeded: true, actorIsPlayer, startedFrom: move.starts[0], move };
      const { clipMoveId, performerSide } = resolveArenaClipPlayback(result);
      const [take] = gameplayClipViews(clipMoveId, performerSide, '');
      assert.equal(take.slug, id);
      assert.equal(take.performerSide, actorIsPlayer ? 'fighter' : 'opponent');
      assert.equal(take.frames, 123);
    }
  }
  const move = byId(fresh);
  assert.deepEqual(move.steps, ['First', 'Second step', 'Third']);
  assert.equal(move.name, 'Test Cross Pass');
  assert.equal(move.belt, 'blue');
  assert.equal(getPositionForSide(resolveArenaOutcome('guard-top', move, 'fighter')), 'side-top');
  assert.equal(byId(advanced).belt, 'brown');
  assert.equal(byId(guide).name, 'Establish the Clinch Control');
  const fighter = { progress: { [fresh]: 50, [guide]: 7, [advanced]: 5 } };
  assert.deepEqual(getTrainingTotals(fighter), { attempts: 62, learned: 3, mastered: 1 });
  assert.equal(visibleBlueProgress(fighter, moves).learned, 2);
});

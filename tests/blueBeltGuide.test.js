import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { blueBeltMetadata } from '../src/data/blueBeltPositions.js';
import { hasRotoEdgeAnimation, pairedStudies } from '../src/data/rotoEdge.js';
import { blueBeltGuide } from '../src/data/blueBeltGuide.js';
import { allMoves, moves, beltMoveCount, blueBeltPositionGroups, trainingStartPositions } from '../src/data/curriculum.js';
import { groupTechniques, stepRuns } from '../src/data/techniqueSteps.js';
import { RichText, TechniqueStep } from '../src/components/TechniqueText.js';
import { createFighter, getBeltStatus, getTrainingTotals, isMoveUnlocked } from '../src/storage.js';
import { createArenaState, getPositionForSide, getArenaSnapshot, isArenaCounterApplicable, resolveArenaOutcome } from '../src/arena/outcome.js';
import { resolveUnityMove } from '../src/unity/bridge.js';

const blue = moves.filter((move) => move.belt === 'blue');
const releasedBlue = blue.filter(move => !move.preview && hasRotoEdgeAnimation(move));
const move = (id) => { const found = allMoves.find((item) => item.id === id); assert.ok(found, id); return found; };

test('approved Word guide retains all 36 techniques and 141 source steps with exact text and bold', () => {
  assert.equal(blueBeltGuide.sourceSha256, '1c72bc9fd0d0a31193d043d5ea2b8ece060ea7a3d3b99abfbeb376c32dd78597');
  // Independently compared to the source DOCX. This pins wording, paragraph
  // boundaries, labels, whitespace, and per-character emphasis together.
  assert.equal(createHash('sha256').update(JSON.stringify(blueBeltGuide.techniques)).digest('hex'), '2295538eacaf35296a9af56d62a77b2438e10ae87ec88a9e36a6bcb17aa96ebc');
  assert.equal(blueBeltGuide.techniques.length, 36);
  assert.equal(blueBeltGuide.techniques.reduce((count, technique) => count + technique.stepDetails.length, 0), 141);
  for (const [index, [id]] of blueBeltMetadata.entries()) {
    if (id === 'headlock-scissors-choke') continue;
    const { name, scenario, stepDetails } = move(id);
    const source = blueBeltGuide.techniques[index];
    if (id === 'headlock-escape-2') {
      assert.equal(scenario, source.scenario);
      continue;
    }
    assert.deepEqual({ name, scenario, stepDetails }, source, id);
  }
});

test('the animated headlock escape uses the four bold scissors choke steps and keeps its film and progress', () => {
  const lesson = move('headlock-escape-2');
  const retired = 'headlock-scissors-choke';
  assert.equal(lesson.name, 'Headlock Escape with Scissors Choke');
  assert.deepEqual(allMoves.filter(item => item.name === lesson.name), [lesson]);
  assert.equal(allMoves.some(item => item.id === retired), false);
  assert.deepEqual(lesson.steps, [
    'Turn sideways, tuck your inside elbow in, and grab your wrist to create a frame against opponents throat.',
    'Shift your hips and body away from the opponent by planting your foot and pushing off.',
    "Bring both legs up to scissor the opponent's neck with your legs and straighten out to pull the opponent back and down.",
    "Hold the opponent's arms, extend with “knees on arteries,” and squeeze for the tap.",
  ]);
  assert.deepEqual(lesson.stepDetails.map(step => step.runs), lesson.steps.map(text => [{ text, bold: true }]));
  assert.equal(hasRotoEdgeAnimation(lesson), true);
  assert.equal(pairedStudies.find(row => row.slug === lesson.id).title, lesson.name);
  assert.equal(lesson.category, 'submission');
  assert.equal(lesson.isSubmission, true);
  assert.equal(lesson.phase, 'Finish');
  assert.deepEqual(lesson.starts, ['headlock', 'side-bottom']);
  assert.equal(lesson.endsIn, 'headlock');
  const fighter = createFighter({ progress: { [lesson.id]: 8, [retired]: 2 }, watchedTechniques: [lesson.id] });
  assert.equal(fighter.progress[lesson.id], 8);
  assert.equal(fighter.progress[retired], 2, 'legacy history is preserved without counting it twice');
  assert.deepEqual(getTrainingTotals(fighter), { attempts: 8, learned: 1, mastered: 0 });
  assert.ok(fighter.watchedTechniques.includes(lesson.id));
});

test('the blue-belt curriculum lists each active lesson and authored blue study once', () => {
  const extra = pairedStudies.filter(row => row.technique && (row.technique.belt ?? 'blue') === 'blue');
  assert.equal(blue.length, 35 + extra.length);
  assert.equal(beltMoveCount('blue'), blue.length);
  assert.equal(blue.reduce((count, technique) => count + technique.steps.length, 0),
    137 + extra.reduce((count, row) => count + row.technique.steps.length, 0));
  assert.equal(new Set(allMoves.map((technique) => technique.id)).size, allMoves.length);
  for (const technique of blue) {
    assert.doesNotMatch(JSON.stringify(technique), /Lesson\s*\d|BBQD/i);
    assert.equal(new Set(technique.steps).size, technique.steps.length, 'plain step identities are unique within a technique');
    assert.deepEqual(technique.steps, technique.stepDetails.map((step) => step.runs.map((run) => run.text).join('')));
  }
});

test('Hip Toss uses five ordered cards, normal unlock and mastery thresholds, and its own progress', () => {
  const toss = move('hip-toss');
  assert.equal(toss.name, 'Hip Toss');
  assert.equal(toss.type, 'technical');
  assert.equal(toss.belt, 'blue');
  assert.equal(toss.startingPositionId, 'standing');
  assert.equal(toss.startingPosition, 'Standing');
  assert.deepEqual(toss.stepDetails.map(step => step.label), ['1.', '2.', '3.', '4.', '5.']);
  assert.deepEqual(toss.stepDetails.map(step => step.runs[0].text), [
    'Control one arm', 'Step across and pivot', 'Bend your knees', 'Turn your shoulders', 'Keep control of the arm',
  ]);
  for (const reps of [0, 4, 5, 49, 50]) {
    const fighter = createFighter({ progress: { 'hip-toss': reps }, watchedTechniques: ['hip-toss'] });
    assert.equal(isMoveUnlocked(fighter, toss), reps >= 5);
    assert.equal(isMoveUnlocked(fighter, move('double-leg-takedown')), false);
    assert.deepEqual(getTrainingTotals(fighter), { learned: Number(reps >= 5), mastered: Number(reps === 50), attempts: reps });
    assert.equal(getBeltStatus(fighter).paths.blue.learned, Number(reps >= 5));
  }
});

test('each released blue technique counts once and the final one unlocks a promotion match', () => {
  assert.equal(releasedBlue.length, 19);
  const original = releasedBlue.filter(technique => technique.id !== 'hip-toss');
  const status = techniques => getBeltStatus(createFighter({ progress: Object.fromEntries(techniques.map(technique => [technique.id, 5])) }));
  for (const [count, stripes] of [[0, 0], [4, 0], [5, 1], [9, 1], [10, 2], [14, 2], [15, 3], [18, 3]]) {
    const rank = status(original.slice(0, count));
    assert.deepEqual([rank.belt, rank.stripes, rank.paths.blue.learned, rank.paths.blue.total], ['white', stripes, count, 19]);
    assert.equal(rank.nextThreshold, [5, 10, 15, 19][stripes]);
    if (count) assert.deepEqual(status([...original.slice(0, count - 1), move('hip-toss')]), rank);
  }
  const ready = status([...original, move('hip-toss')]);
  assert.deepEqual([ready.belt, ready.stripes, ready.paths.blue.learned], ['white', 4, 19]);
  assert.deepEqual([ready.target, ready.ready, ready.nextThreshold], ['blue', true, null]);
  assert.deepEqual(status(blue), ready, 'unreleased guide lessons do not raise the promotion threshold');
});

test('higher techniques count only after the earlier path is complete, and empty paths cannot promote', () => {
  const last = releasedBlue.at(-1);
  const progress = Object.fromEntries(allMoves.map(technique => [technique.id, 50]));
  progress[last.id] = 4;
  const rank = earnedBelt => {
    const { belt, stripes } = getBeltStatus(createFighter({ progress, earnedBelt }));
    return [belt, stripes];
  };
  assert.deepEqual(rank(), ['white', 3], 'mastery, previews and prior purple practice cannot replace a missing lesson');
  progress[last.id] = 5;
  assert.deepEqual(rank(), ['white', 4]);
  assert.deepEqual(rank('blue'), ['blue', 4], 'saved Omoplata practice counts after earning blue');
  progress['purple-omoplata'] = 4;
  assert.deepEqual(rank('blue'), ['blue', 0], 'purple previews grant no promotion credit');
  progress['purple-omoplata'] = 5;
  assert.deepEqual(rank('purple'), ['purple', 0], 'no brown or black path is released yet');
});

test('source variations and irregular numbering are retained without lesson labels', () => {
  assert.equal(move('trap-roll-punch-block').name, 'Trap and Roll Escape punch block variation');
  assert.deepEqual(move('elbow-escape-fish-hook').stepDetails.map((step) => step.label), ['1.', '2.', '3.']);
  assert.deepEqual(move('elbow-escape-heel-drag').stepDetails.map((step) => step.label), ['1.', '2.', '2.']);
  assert.match(move('take-back-guard-head-arm').name, /\(Step 1: Head and Arm Control\)/);
  assert.match(move('take-back-guard-final-getup').name, /\(Step 2: Final Getup\)/);
  assert.match(move('standing-headlock-defense').steps[0], /\[confirm arm wording\]/);
  assert.match(move('take-back-guard-final-getup').steps[1], /tucking tucking/);
  assert.equal(move('headlock-escape-2').scenario, 'When opponent has you in headlock on the ground.');
});

test('safe rich text renders the original emphasis for learning and shuffled sequences', () => {
  const technique = move('trap-roll-escape');
  const html = renderToStaticMarkup(createElement(TechniqueStep, { move: technique, step: technique.steps[0] }));
  assert.equal(html, '<strong>Trap the opponent&#x27;s wrist</strong> against your chest using a thumbless monkey grip.');
  assert.deepEqual(stepRuns(technique, [...technique.steps].reverse().at(-1)), technique.stepDetails[0].runs);
  const escaped = renderToStaticMarkup(createElement(RichText, { runs: [{ text: '<img src=x onerror=alert(1)>', bold: true }] }));
  assert.equal(escaped, '<strong>&lt;img src=x onerror=alert(1)&gt;</strong>');
  const punch = move('basic-punch');
  assert.deepEqual(punch.steps.map(step => renderToStaticMarkup(createElement(TechniqueStep, { move: punch, step }))), [
    '<strong>Clench your fist</strong>',
    'Throw your right hand at the ribs, <strong>punching through your target</strong> by aiming a few inches past it.',
  ]);
  const kick = move('basic-kick');
  assert.equal(kick.name, 'Low Kick');
  assert.deepEqual(kick.steps.map(step => renderToStaticMarkup(createElement(TechniqueStep, { move: kick, step }))), [
    '<strong>Raise your right knee</strong>',
    'Swing your right leg low, <strong>aiming at the lead shin</strong>, then return to guard.',
  ]);
});

test('each technique appears exactly once under the performing player starting position', () => {
  const groups = groupTechniques(blue, blueBeltPositionGroups);
  assert.deepEqual(groups.flatMap(group => group.moves.map(move => move.id)).sort(), blue.map(move => move.id).sort());
  for (const [id, group] of [['trap-roll-escape', 'mount-bottom'], ['americana-armlock', 'mount-top'], ['kimura-guard', 'guard-bottom'], ['take-back-guard-final-getup', 'side-bottom'], ['headlock-escape-2', 'headlock'], ['standing-headlock-defense', 'standing-headlock'], ['blocking-standing-punch-from-ground', 'open-guard-bottom'], ['double-ankle-sweep', 'open-guard-bottom']]) {
    assert.equal(move(id).startingPositionId, group);
  }
  const purple = moves.filter(technique => technique.belt === 'purple');
  assert.equal(groupTechniques(purple, blueBeltPositionGroups).flatMap(group => group.moves).length, purple.length);
});

test('retired moves and split variants cannot inherit progression or inflate current totals', () => {
  const fighter = createFighter({ progress: { 'mount-positional-control': 50, 'double-underhook-guard-pass': 50, 'take-the-back-guard': 50, 'trap-roll-escape': 5, 'rear-naked-choke': 11 } });
  assert.equal(fighter.progress['take-the-back-guard'], 50, 'archived progress is preserved, not destroyed');
  for (const id of ['mount-positional-control', 'double-underhook-guard-pass', 'take-the-back-guard']) assert.equal(allMoves.some((technique) => technique.id === id), false);
  for (const id of ['take-back-guard-head-arm', 'take-back-guard-final-getup', 'trap-roll-punch-block']) assert.equal(isMoveUnlocked(fighter, move(id)), false);
  assert.equal(getBeltStatus(fighter).paths.blue.learned, 2);
  assert.equal(getBeltStatus(fighter).paths.blue.total, releasedBlue.length);
  const clean = createFighter({ progress: { 'trap-roll-escape': 5, 'rear-naked-choke': 11 } });
  assert.deepEqual(getTrainingTotals(fighter), getTrainingTotals(clean));
  const complete = createFighter({ progress: Object.fromEntries(blue.map((technique) => [technique.id, 5])) });
  assert.equal(getBeltStatus(complete).ready, true);
});

test('headlocks, rear clinch, guard-side and standing-over-guard keep inverse roles distinct', () => {
  for (const [position, opposite] of [['standing-headlock', 'standing-headlock-top'], ['rear-clinch', 'rear-clinch-defending'], ['open-guard-bottom', 'open-guard-top'], ['guard-side-bottom', 'guard-side-top']]) {
    const state = createArenaState(position);
    assert.equal(getPositionForSide(state), position);
    assert.equal(getPositionForSide(state, 'opponent'), opposite);
    assert.equal(getArenaSnapshot(state).exactPositionAvailable, false);
  }
  assert.equal(getArenaSnapshot('standing-headlock').key, 'standing');
  assert.equal(isArenaCounterApplicable(move('standing-headlock-defense'), 'headlock', move('protect-position')), false);
  assert.equal(move('headlock-escape-2').starts.includes('standing-headlock'), false);
  assert.equal(isArenaCounterApplicable(move('guillotine-defense'), 'guard-top', move('guillotine-choke')), false);
});

test('every replacement technique has a reachable position start for positional rounds', () => {
  for (const technique of blue) {
    assert.ok(trainingStartPositions.some(position => technique.starts.includes(getPositionForSide(createArenaState(position)))), technique.id);
  }
  assert.ok(trainingStartPositions.includes('open-guard-bottom'));
  assert.ok(trainingStartPositions.includes('standing-headlock'));
  assert.ok(trainingStartPositions.includes('guard-side-bottom'));
});

test('split back take follows its intermediate setup before obtaining rear control', () => {
  for (const side of ['fighter', 'opponent']) {
    const initial = createArenaState('guard-bottom', side);
    const setup = resolveArenaOutcome(initial, move('take-back-guard-head-arm'), side);
    assert.equal(getPositionForSide(setup, side), 'guard-side-bottom');
    assert.equal(setup.controlSide, null);
    assert.equal(move('take-back-guard-final-getup').starts.includes(getPositionForSide(setup, side)), true);
    const finish = resolveArenaOutcome(setup, move('take-back-guard-final-getup'), side);
    assert.equal(finish.controlSide, side);
    assert.equal(getPositionForSide(finish, side), 'back-control');
  }
});

test('guide finishes replace former inferred endpoints for both performers', () => {
  for (const side of ['fighter', 'opponent']) {
    for (const id of ['rear-takedown', 'double-ankle-sweep', 'side-mount-to-full-mount']) {
      const technique = move(id);
      assert.equal(getPositionForSide(resolveArenaOutcome(createArenaState(technique.starts[0], side), technique, side), side), 'mount-top');
    }
    const held = createArenaState('standing-headlock', side);
    assert.equal(getPositionForSide(resolveArenaOutcome(held, move('standing-headlock-defense'), side), side), 'mount-top');
  }
});

test('new variations never silently reuse a different technique animation', () => {
  for (const id of ['trap-roll-punch-block', 'elbow-escape-fish-hook', 'armbar-twisting-control', 'take-back-guard-final-getup']) assert.equal(resolveUnityMove(id), null);
  assert.equal(resolveUnityMove('rear-naked-choke'), 'rear_naked_choke');
});

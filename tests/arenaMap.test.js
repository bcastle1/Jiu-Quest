import assert from 'node:assert/strict';
import test from 'node:test';
import { allMoves } from '../src/data/curriculum.js';
import { techniqueMap, flowLanes } from '../src/arena/techniqueMap.js';

test('the overview separates the two kinds of guard and leads to real finish options', () => {
  const lanes = flowLanes(techniqueMap({}), false, false);
  function route(id) {
    return lanes.find(lane => lane.entries.some(([, edges]) => edges.some(edge => edge.move.id === id)));
  }
  const toss = route('hip-toss');
  assert.equal(toss.hub, 'side-top');
  assert.ok(toss.entries.some(([role, edges]) => role === 'standing' && edges.some(edge => edge.move.id === 'hip-toss')));
  const trap = route('trap-roll-escape');
  assert.equal(trap.hub, 'guard-top');
  assert.ok(trap.exits.some(edge => edge.move.id === 'kimura-guard' && edge.move.isSubmission && edge.enabled));
  assert.ok(trap.exits.some(edge => edge.move.id === 'arena-pass' && edge.enabled));
  const elbow = route('elbow-escape-fish-hook');
  assert.equal(elbow.hub, 'guard-bottom');
  assert.ok(elbow.exits.some(edge => edge.move.id === 'kimura-guard' && edge.move.isSubmission && edge.enabled));
  assert.ok(elbow.exits.some(edge => edge.move.id === 'triangle-choke' && edge.move.isSubmission));
});

test('all transitions traces every change of position, never a hold or a finish as a new turn', () => {
  const settings = arena => Object.fromEntries(allMoves.map(move => [move.id, { arena }]));
  for (const graph of [techniqueMap({}), techniqueMap(settings(false)), techniqueMap(settings(true))]) {
    for (const enabledOnly of [false, true]) {
      const expected = Object.values(graph).flat().filter(edge => edge.position !== edge.from &&
        !edge.move.isSubmission && (!enabledOnly || edge.enabled));
      const seen = new Set();
      for (const { hub, entries, exits } of flowLanes(graph, enabledOnly, true)) {
        for (const [role, edges] of entries) {
          for (const edge of edges) {
            assert.equal(edge.from, role);
            assert.equal(edge.position, hub);
            assert.ok(!seen.has(edge));
            seen.add(edge);
          }
        }
        assert.ok(exits.length, hub);
        for (const edge of exits) {
          assert.equal(edge.from, hub);
          if (enabledOnly) assert.ok(edge.enabled);
        }
      }
      assert.deepEqual(seen, new Set(expected));
    }
  }
});

test('turning off the required attack removes its counter from active routes', () => {
  const graph = techniqueMap({ 'guillotine-choke': { arena: false }, 'guillotine-defense': { arena: true } });
  for (const role of ['standing', 'clinch']) {
    const counter = graph[role].find(edge => edge.move.id === 'guillotine-defense');
    assert.equal(counter.threat.id, 'guillotine-choke');
    assert.equal(counter.enabled, false);
    assert.equal(counter.status, 'Attack off');
  }
  const headlock = graph.standing.find(edge => edge.move.id === 'standing-headlock-defense');
  assert.equal(headlock.enabled, true);
  assert.equal(headlock.threat, null);
  assert.equal(headlock.position, 'mount-top');
});

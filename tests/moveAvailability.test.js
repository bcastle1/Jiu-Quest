import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import {
  arenaModes, defaultArenaMode, defaultArenaSeconds, defaultTournamentSeconds, maxArenaSeconds,
  storedTournamentSeconds, validArenaMode, validArenaSeconds,
} from '../src/arenaModes.js';
import {
  defaultLeaderboardWeights, leaderboardLabels, maxLeaderboardWeight, storedLeaderboardWeights, validLeaderboardWeights,
} from '../src/leaderboardWeights.js';
import { allMoves, positionLabels, starterMoves } from '../src/data/curriculum.js';
import {
  hasArenaAnimation, moveSurfaces, preferredTechnique,
  isMoveVisible, updateAvailability, visibleBlueProgress,
} from '../src/moveAvailability.js';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import studies from '../src/unreal/techniqueStudies.json' with { type: 'json' };
import { publishedMoveIds, settingsHandler } from '../settings-service/handler.js';
import { defaultNpcs, getBeltStatus, isMoveUnlocked } from '../src/storage.js';
import {
  defaultAdminSettings, defaultMusicTracks, musicLimits, publicMusic, validMusic, validOutcome, validPublicMusic,
} from '../src/platformSettings.js';
import { maxRivals, normalizeRivals } from '../src/rivals.js';

const catalog = Object.fromEntries(allMoves.map(m => [m.id, moveSurfaces]));
const visible = (settings, surface) => allMoves.filter(m => isMoveVisible(settings, m, surface));
const defaultScoresAndTimers = {
  arenaSeconds: defaultArenaSeconds, defaultArenaMode, tournamentSeconds: defaultTournamentSeconds,
  leaderboardWeights: defaultLeaderboardWeights, maxFightersPerAccount: 2,
};

test('paired films define the Training and Insights defaults, with two extra strikes in Academy', () => {
  const registered = [...studies.map(study => study.slug), 'straight-armlock-mount'];
  const animated = allMoves.filter(move => ['fighter', 'opponent'].every(side =>
    gameplayClipViews(unrealClipMoveId(move.id), side, '').some(clip =>
      clip.kind === 'film' && clip.slug === move.id && clip.performerSide === side)));
  assert.deepEqual(animated.map(move => move.id).sort(), registered.sort());
  for (const move of animated) {
    assert.ok(!move.preview && move.steps.length && move.starts.length, move.id + ' must be a full technique');
    const watchedTechniques = [move.id];
    assert.equal(isMoveUnlocked({ progress: { [move.id]: 4 }, watchedTechniques }, move), false, move.id);
    assert.equal(isMoveUnlocked({ progress: { [move.id]: 5 } }, move), false, move.id);
    assert.ok(isMoveUnlocked({ progress: { [move.id]: 5 }, watchedTechniques }, move), move.id);
  }
  for (const surface of ['training', 'insights']) assert.deepEqual(visible({}, surface), animated);
  const arena = allMoves.filter(move => animated.includes(move) || ['basic-punch', 'basic-kick'].includes(move.id));
  assert.deepEqual(visible({}, 'arena'), arena);
  assert.deepEqual(allMoves.filter(hasArenaAnimation), arena);
  assert.ok(animated.some(move => move.id === 'straight-armlock-mount'));
  assert.ok(animated.some(move => move.id === 'purple-omoplata'));
  assert.ok(starterMoves.every(move => !animated.includes(move)));
  assert.equal(animated.filter(move => move.id === 'hip-toss').length, 1);
  for (const move of allMoves) {
    for (const page of catalog[move.id]) {
      const original = isMoveVisible({}, move, page);
      const changed = updateAvailability({}, move, page, !original);
      for (const other of moveSurfaces) {
        assert.equal(isMoveVisible(changed, move, other), other === page ? !original : isMoveVisible({}, move, other));
      }
      assert.deepEqual(updateAvailability(changed, move, page, original), {});
    }
  }
});

for (const id of ['basic-punch', 'basic-kick']) {
  test(`${id} respects explicit Admin switches and defaults to Academy without requiring reps`, () => {
    const strike = allMoves.find(move => move.id === id);
    assert.equal(strike.belt, 'white');
    assert.deepEqual(strike.starts, ['standing']);
    assert.ok(isMoveUnlocked({ progress: {} }, strike));
    const switches = availability => moveSurfaces.map(surface => isMoveVisible(availability, strike, surface));
    assert.deepEqual(switches({}), [false, true, false]);
    const hidden = { [id]: { training: true, arena: false, insights: true } };
    assert.deepEqual(switches(hidden), [true, false, true]);
    assert.deepEqual(switches({ [id]: { arena: true } }), [false, true, false]);
    assert.deepEqual(updateAvailability(hidden, strike, 'arena', true), {
      [id]: { training: true, insights: true },
    });
  });
}

test('the fish hook escape and Guillotine Defense each use their own reps in Academy and Insights', () => {
  for (const [id, other] of [['elbow-escape-fish-hook', 'elbow-escape-heel-drag'], ['guillotine-defense', 'guillotine-choke']]) {
    const move = visible({}, 'training').find(entry => entry.id === id);
    assert.ok(move && visible({}, 'arena').includes(move), id);
    const fighter = { progress: { [other]: 5, [id]: 4 }, watchedTechniques: [id] };
    assert.equal(isMoveUnlocked(fighter, move), false);
    const insights = visible({}, 'insights');
    const before = visibleBlueProgress(fighter, insights);
    fighter.progress[id]++;
    assert.equal(isMoveUnlocked(fighter, move), true);
    assert.equal(visibleBlueProgress(fighter, insights).learned, before.learned + 1);
  }
});

test('hidden selections fall back inside their belt, then outside it, including empty pages', () => {
  const blue = visible({}, 'insights').filter(item => item.belt === 'blue' && !item.preview);
  const [move, ...without] = blue;
  assert.equal(preferredTechnique(without, move.id, 'blue'), without[0]);
  assert.equal(preferredTechnique(starterMoves, move.id, 'blue'), starterMoves[0]);
  assert.equal(preferredTechnique([], move.id, 'blue'), undefined);
  const fighter = { progress: { [move.id]: 7 }, watchedTechniques: [move.id] };
  const rank = getBeltStatus(fighter);
  const hidden = updateAvailability({}, move, 'insights', false);
  assert.deepEqual(visibleBlueProgress(fighter, visible(hidden, 'insights')), { learned: 0, total: without.length, percent: 0 });
  assert.deepEqual(visibleBlueProgress(fighter, []), { learned: 0, total: 0, percent: 0 });
  assert.equal(isMoveUnlocked(fighter, move), true);
  assert.equal(isMoveUnlocked({ progress: {} }, move), false);
  assert.deepEqual(getBeltStatus(fighter), rank);
});

function settingsFixture(loadMoveIds, notify) {
  const salt = randomBytes(16).toString('hex');
  const code = randomBytes(20).toString('hex');
  const env = {
    ADMIN_SESSION_KEY: randomBytes(32).toString('hex'),
    ADMIN_CODE_VERIFIER: salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex'),
  };
  let state = { snapshot: { availability: {}, version: 0 } };
  let writes = 0;
  const handler = settingsHandler({
    env, catalog, loadMoveIds, notify, read: async () => state,
    write: async (snapshot, etag) => {
      if (state.etag !== etag) return false;
      state = { snapshot, etag: String(++writes) };
      return true;
    },
  });
  const send = async (method, body, token, origin = 'https://jiuquest.com', extraHeaders) => {
    const headers = { origin, ...(token && { authorization: 'Bearer ' + token }), 'content-type': 'application/json', ...extraHeaders };
    const result = { headers: {} };
    await handler({ method, body, headers }, {
      setHeader(key, value) { result.headers[key] = value; },
      status(value) { result.status = value; return this; },
      json(payload) { result.body = payload; },
      end() {},
    });
    return result;
  };
  return { code, send, get writes() { return writes; } };
}

test('only committed changes announce their revisions, even when delivery is interrupted', async () => {
  const notices = [];
  const fixture = settingsFixture(undefined, hint => {
    notices.push({ ...hint, writes: fixture.writes });
    if (hint.version === 2) throw new Error('temporary outage');
  });
  const { send, code } = fixture;
  const { token } = (await send('POST', { code })).body;
  const { algorithm, categoryWeights } = defaultAdminSettings;
  const draft = { availability: {}, version: 0 };
  assert.equal((await send('PUT', draft)).status, 401);
  assert.equal((await send('PUT', { version: 0, music: {} }, token)).status, 400);
  assert.equal((await send('PUT', draft, token)).status, 200);
  assert.equal((await send('PUT', draft, token)).status, 409);
  assert.equal((await send('PUT', { version: 1, blockedWords: ['sample'] }, token)).status, 200);
  assert.equal((await send('PUT', { version: 2, outcome: { algorithm, categoryWeights } }, token)).status, 200);
  const music = { activeTrackId: 'soundtrack', volume: 0.5, tracks: defaultMusicTracks };
  assert.equal((await send('PUT', { version: 3, music }, token)).status, 200);
  assert.equal((await send('PUT', { rivalVersion: 0, rivals: defaultNpcs }, token)).status, 200);
  assert.deepEqual(notices, [
    { version: 1, rivalVersion: 0, writes: 1 },
    { version: 2, rivalVersion: 0, writes: 2 },
    { version: 3, rivalVersion: 0, writes: 3 },
    { version: 4, rivalVersion: 0, writes: 4 },
    { version: 4, rivalVersion: 1, writes: 5 },
  ]);
});

test('shared settings enforce authentication, field validation and concurrent publishing', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const preflight = await send('OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['Access-Control-Allow-Origin'], 'https://jiuquest.com');
  assert.equal((await send('POST', { code }, null, 'https://unrelated.invalid')).status, 403);
  assert.equal((await send('POST', { code: 'wrong' })).status, 401);
  const { token } = (await send('POST', { code })).body;
  assert.ok(token);
  const draft = { version: 0, availability: { 'basic-punch': { arena: false, training: true }, 'hip-toss': { training: true, arena: false, insights: false } } };
  assert.equal((await send('PUT', draft)).status, 401);
  assert.equal((await send('PUT', draft, token + '0')).status, 401);
  for (const availability of [null, [], { bad: {} }, { 'hip-toss': { unknown: true } }, { 'basic-punch': { arena: 1 } }, { constructor: {} }]) {
    assert.equal((await send('PUT', { version: 0, availability }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  const simultaneous = await Promise.all([send('PUT', draft, token), send('PUT', draft, token)]);
  assert.deepEqual(simultaneous.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual((await send('GET')).body, { ...draft, version: 1, ...defaultScoresAndTimers });
  assert.equal((await send('PUT', draft, token)).status, 409);
  assert.equal((await send('PUT', { version: 1, availability: {} }, token)).status, 200);
  assert.deepEqual((await send('GET')).body, { version: 2, availability: {}, ...defaultScoresAndTimers });
  assert.equal(fixture.writes, 2);
});

test('outcome weights reach players and survive unrelated publications without stale overwrites', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const { token } = (await send('POST', { code })).body;
  assert.equal((await send('GET')).body.outcome, undefined);
  const algorithm = { ...defaultAdminSettings.algorithm, submissionSpeed: 0, npcVariance: 35 };
  const categoryWeights = { ...defaultAdminSettings.categoryWeights, takedown: 1.6 };
  const outcome = { algorithm, categoryWeights };
  const draft = { version: 0, outcome };
  assert.equal((await send('PUT', draft)).status, 401);
  assert.equal((await send('PUT', { ...draft, availability: {} }, token)).status, 400);
  for (const bad of [
    null, [], {}, { algorithm }, { categoryWeights }, { ...outcome, music: {} },
    { ...outcome, categoryWeights: { ...categoryWeights, unknown: 1 } },
    ...[0.39, 1.61, '1', null].map(pass => ({ ...outcome, categoryWeights: { ...categoryWeights, pass } })),
    ...[{ npcVariance: 36 }, { npcVariance: 3.5 }, { submissionSpeed: -0.1 }, { baseTechnique: 0 },
      { matchBonus: 2.1 }, { stepAccuracy: '1' }, { newField: 1 }].map(patch => ({
      ...outcome, algorithm: { ...algorithm, ...patch },
    })),
  ]) {
    assert.equal(validOutcome(bad), false);
    assert.equal((await send('PUT', { version: 0, outcome: bad }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  const simultaneous = await Promise.all([send('PUT', draft, token), send('PUT', draft, token)]);
  assert.deepEqual(simultaneous.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual((await send('GET')).body.outcome, outcome);
  assert.equal((await send('PUT', draft, token)).status, 409);
  const legacy = await send('PUT', { version: 1, availability: { 'hip-toss': { arena: false } } }, token);
  assert.deepEqual(legacy.body.outcome, outcome);
  const words = await send('PUT', { version: 2, blockedWords: ['spark'] }, token);
  assert.deepEqual(words.body.outcome, outcome);
  const roster = await send('PUT', { rivalVersion: 0, rivals: defaultNpcs }, token);
  assert.deepEqual(roster.body.outcome, outcome);
  assert.deepEqual((await send('GET')).body, roster.body);
});

test('combat percentages validate, publish and survive saves from older Admin clients', async () => {
  const { code, send } = settingsFixture();
  const { token } = (await send('POST', { code })).body;
  const { categoryWeights } = defaultAdminSettings;
  const old = { ...defaultAdminSettings.algorithm };
  delete old.defendPositionPercent;
  delete old.takedownVsStrikePercent;
  const save = (version, patch) => send('PUT', { version, outcome: { algorithm: { ...old, ...patch }, categoryWeights } }, token);
  assert.equal(validOutcome({ algorithm: old, categoryWeights }), true);
  for (const [key, max] of [['defendPositionPercent', 200], ['takedownVsStrikePercent', 100]]) {
    for (const bad of [null, '50', false, -1, 9.5, max + 1]) {
      assert.equal((await save(0, { [key]: bad })).status, 400);
    }
  }
  assert.deepEqual((await save(0, {})).body.outcome.algorithm, defaultAdminSettings.algorithm);
  for (const [version, defendPositionPercent, takedownVsStrikePercent] of [[1, 200, 0], [2, 0, 100], [3, 80, 25]]) {
    const patch = { defendPositionPercent, takedownVsStrikePercent };
    assert.equal((await save(version, patch)).status, 200);
    assert.deepEqual((await send('GET')).body.outcome.algorithm, { ...old, ...patch });
  }
  const legacy = await save(4, { stepAccuracy: 2 });
  assert.deepEqual(legacy.body.outcome.algorithm, { ...old, stepAccuracy: 2, defendPositionPercent: 80, takedownVsStrikePercent: 25 });
});

test('music publication sends only enabled tracks and player fields to the public', async () => {
  const { code, send } = settingsFixture();
  const { token } = (await send('POST', { code })).body;
  const [first] = defaultMusicTracks;
  const visible = { ...first, url: 'https://media.example.org/loop%201.mp3', source: 'Editorial', notes: 'Private notes' };
  const hidden = { ...first, id: 'track-2', title: 'In review', url: '', playerEnabled: false };
  const music = { activeTrackId: first.id, volume: 0.2, tracks: [visible, hidden] };
  const draft = { version: 0, music };
  assert.equal((await send('GET')).body.music, undefined);
  assert.equal((await send('PUT', draft)).status, 401);
  assert.equal((await send('PUT', draft, token, 'https://unrelated.invalid')).status, 403);
  const saved = await send('PUT', draft, token);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.version, 1);
  assert.deepEqual(saved.body.music, music);
  const guest = await send('GET');
  const { source, notes, ...publicTrack } = visible;
  assert.deepEqual(guest.body.music, { ...music, tracks: [publicTrack] });
  assert.deepEqual(guest.body.music, publicMusic(music));
  assert.equal(validPublicMusic(guest.body.music), true);
  assert.equal(validPublicMusic(music), false);
  assert.equal(validMusic(guest.body.music), false);
  assert.match(guest.headers['Cache-Control'], /no-store/);
  assert.match(guest.headers.Vary, /Authorization/);
  assert.deepEqual((await send('GET', undefined, token)).body, saved.body);
  assert.equal((await send('GET', undefined, token + '0')).status, 401);
  assert.equal((await send('PUT', { version: 1, music: guest.body.music }, token)).status, 400);
  const legacy = await send('PUT', { version: 1, availability: {} }, token);
  assert.deepEqual(legacy.body.music, guest.body.music);
  const { algorithm, categoryWeights } = defaultAdminSettings;
  const outcome = { algorithm, categoryWeights };
  const weights = await send('PUT', { version: 2, outcome }, token);
  assert.deepEqual(weights.body.music, guest.body.music);
  const words = await send('PUT', { version: 3, blockedWords: ['spark'] }, token);
  assert.deepEqual(words.body.music, guest.body.music);
  const roster = await send('PUT', { rivalVersion: 0, rivals: defaultNpcs }, token);
  assert.deepEqual(roster.body.music, guest.body.music);
  assert.deepEqual((await send('GET', undefined, token)).body.music, music);
  assert.equal((await send('PUT', { ...draft, version: 2 }, token)).status, 409);
  const allHidden = { volume: 0, activeTrackId: '', tracks: [hidden] };
  const removed = await send('PUT', { version: 4, music: allHidden }, token);
  assert.deepEqual(removed.body.outcome, outcome);
  assert.deepEqual((await send('GET')).body.music, { ...allHidden, tracks: [] });
  assert.equal(validPublicMusic(publicMusic(allHidden)), true);
  assert.deepEqual((await send('GET', undefined, token)).body.music, allHidden);
});

test('shared music validates complete bounded metadata, safe asset paths and an available default', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const { token } = (await send('POST', { code })).body;
  const [track] = defaultMusicTracks;
  const music = { activeTrackId: 'soundtrack', volume: 0.8, tracks: [track] };
  assert.equal(validMusic(music), true);
  assert.equal(validMusic({ ...music, activeTrackId: 'licensed-lesson-one' }), true);
  const tracks = Array.from({ length: musicLimits.tracks }, (_, i) => ({
    ...track, id: 'track-' + i, notes: 'a'.repeat(musicLimits.notes),
  }));
  for (const bad of [
    null, [], {}, { ...music, enabled: true }, { ...music, tracks: [] },
    { ...music, tracks: [track, track] }, { ...music, tracks: [...tracks, track] },
    { ...music, activeTrackId: track.id, tracks: [{ ...track, playerEnabled: false }] },
    ...['', 'missing', 'licensed-', 1].map(activeTrackId => ({ ...music, activeTrackId })),
    ...[-1, 0.81, '0.5'].map(volume => ({ ...music, volume })),
    ...[{ id: 'licensed-abc' }, { id: 'soundtrack' }, { title: '   ' }, { bpm: 181 }, { bpm: 89.5 },
      { source: null }, { notes: 'a'.repeat(musicLimits.notes + 1) }, { extra: true }, { playerEnabled: 1 },
      ...['//other.example/track.wav', 'http://other.example/track.wav', 'https://user:pass@example.org/a.mp3',
        'data:audio/wav;base64,AA==', '/asset.js', 'file:///a.mp3', '/audio/a.wav?token=1', '/audio/a.wav#clip',
        '/a/../song.mp3', '/a/%2e%2e/song.mp3', '/\\example.org/song.mp3', '/a%3Ftoken=1.mp3',
      ].map(url => ({ url }))].map(patch => ({ ...music, tracks: [{ ...track, ...patch }] })),
  ]) {
    assert.equal((await send('PUT', { version: 0, music: bad }, token)).status, 400);
  }
  const draft = { version: 0, music: { ...music, tracks } };
  assert.equal((await send('PUT', { ...draft, blockedWords: [] }, token)).status, 400);
  assert.equal((await send('PUT', { ...draft, extra: 'x'.repeat(128 * 1024) }, token)).status, 413);
  assert.equal(fixture.writes, 0);
  assert.equal((await send('PUT', draft, token)).status, 200);
  assert.deepEqual((await send('GET')).body.music, publicMusic(draft.music));
});

test('Academy start overrides validate exact technique and role IDs and preserve legacy edits', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const initial = (await send('GET')).body;
  assert.ok(!Object.hasOwn(initial, 'arenaStarts'));
  const arenaStarts = { 'hip-toss': ['clinch', 'standing'], 'headlock-escape-2': ['side-bottom'], 'rear-takedown': [] };
  const draft = { ...initial, arenaStarts, availability: { 'hip-toss': { training: false } }, maxFightersPerAccount: 4 };
  assert.equal((await send('PUT', draft)).status, 401);
  const { token } = (await send('POST', { code })).body;
  assert.equal((await send('PUT', draft, token, 'https://unrelated.invalid')).status, 403);
  for (const invalid of [
    null, false, 1, 'standing', [], { unknown: [] }, { constructor: [] }, { ['__proto__']: [] },
    { 'Hip Toss': ['standing'] }, { 'arena-stand-up': ['clinch'] },
    ...[null, {}, 'standing', [false], [1], [null], [{}], [['standing']], [''], ['Standing'],
      ['standing '], ['mount'], ['constructor'], ['__proto__'], ['standing', 'standing'],
    ].map(positions => ({ 'hip-toss': positions })),
  ]) {
    assert.equal((await send('PUT', { ...draft, arenaStarts: invalid }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  const simultaneous = await Promise.all([send('PUT', draft, token), send('PUT', draft, token)]);
  assert.deepEqual(simultaneous.map(res => res.status).sort(), [200, 409]);
  assert.deepEqual((await send('GET')).body, { ...draft, version: 1 });
  assert.equal((await send('PUT', { ...draft, arenaStarts: {} }, token)).status, 409);
  const legacy = await send('PUT', { version: 1, availability: draft.availability }, token);
  assert.deepEqual(legacy.body, { ...draft, version: 2 });
  const words = await send('PUT', { version: 2, blockedWords: ['spark'] }, token);
  assert.deepEqual(words.body.arenaStarts, arenaStarts);
  const roster = await send('PUT', { rivalVersion: 0, rivals: defaultNpcs }, token);
  assert.deepEqual(roster.body.arenaStarts, arenaStarts);
  const reset = await send('PUT', { version: 3, availability: draft.availability, arenaStarts: {} }, token);
  assert.deepEqual(reset.body, { ...roster.body, version: 4, arenaStarts: {} });
  assert.deepEqual((await send('GET')).body, reset.body);
});

test('Academy endings allow one exact role or hold and preserve independent edits from older clients', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const initial = (await send('GET')).body;
  assert.ok(!Object.hasOwn(initial, 'arenaEnds'));
  const arenaEnds = { 'hip-toss': 'guard-bottom', 'rear-takedown': 'hold', 'rear-naked-choke': 'mount-top' };
  const draft = { ...initial, arenaEnds, arenaStarts: { 'hip-toss': ['clinch'] }, maxFightersPerAccount: 3 };
  assert.equal((await send('PUT', draft)).status, 401);
  const { token } = (await send('POST', { code })).body;
  assert.equal((await send('PUT', draft, token, 'https://unrelated.invalid')).status, 403);
  for (const invalid of [
    null, false, 1, 'standing', [], { unknown: 'hold' }, { constructor: 'standing' }, { ['__proto__']: 'hold' },
    { 'Hip Toss': 'clinch' }, { 'arena-stand-up': 'scramble' },
    ...[null, false, 1, {}, [], ['standing'], ['standing', 'clinch'], '', 'Standing', 'standing ', 'mount',
      'default', 'Hold', 'constructor', '__proto__'].map(position => ({ 'hip-toss': position })),
  ]) {
    assert.equal((await send('PUT', { ...draft, arenaEnds: invalid }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  const simultaneous = await Promise.all([send('PUT', draft, token), send('PUT', draft, token)]);
  assert.deepEqual(simultaneous.map(res => res.status).sort(), [200, 409]);
  assert.deepEqual((await send('GET')).body, { ...draft, version: 1 });
  assert.equal((await send('PUT', { ...draft, arenaEnds: {} }, token)).status, 409);
  const arenaStarts = { 'hip-toss': ['standing'] };
  const legacy = await send('PUT', { version: 1, availability: {}, arenaStarts }, token);
  assert.deepEqual(legacy.body, { ...draft, arenaStarts, version: 2 });
  const words = await send('PUT', { version: 2, blockedWords: ['spark'] }, token);
  assert.deepEqual(words.body.arenaEnds, arenaEnds);
  const roster = await send('PUT', { rivalVersion: 0, rivals: defaultNpcs }, token);
  assert.deepEqual(roster.body.arenaEnds, arenaEnds);
  const edited = await send('PUT', { version: 3, availability: {}, arenaEnds: { 'hip-toss': 'back-control' } }, token);
  assert.deepEqual(edited.body, { ...roster.body, version: 4, arenaEnds: { 'hip-toss': 'back-control' } });
  const reset = await send('PUT', { version: 4, availability: {}, arenaEnds: {} }, token);
  assert.deepEqual(reset.body, { ...roster.body, version: 5, arenaEnds: {} });
  assert.deepEqual((await send('GET')).body, reset.body);
});

test('Academy endings by start validate both roles and survive concurrent and legacy edits', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const initial = (await send('GET')).body;
  assert.ok(!Object.hasOwn(initial, 'arenaEndsByStart'));
  const arenaEndsByStart = {
    'hip-toss': { standing: 'mount-top', clinch: 'hold' },
    'rear-naked-choke': { 'mount-top': 'back-control' },
  };
  const draft = {
    ...initial, arenaEndsByStart, arenaStarts: { 'hip-toss': ['standing', 'clinch'] },
    arenaEnds: { 'hip-toss': 'side-top' }, maxFightersPerAccount: 3,
  };
  assert.equal((await send('PUT', draft)).status, 401);
  const { token } = (await send('POST', { code })).body;
  assert.equal((await send('PUT', draft, token, 'https://unrelated.invalid')).status, 403);
  for (const invalid of [
    null, false, 1, 'standing', [], { unknown: { standing: 'hold' } }, { constructor: {} }, { ['__proto__']: {} },
    ...[null, false, 1, 'hold', [], ['standing']].map(value => ({ 'hip-toss': value })),
    ...['', 'hold', 'Standing', 'standing ', 'mount', 'constructor', '__proto__'].map(from => ({ 'hip-toss': { [from]: 'hold' } })),
    ...[null, false, 1, {}, ['standing'], '', 'Standing', 'Hold', 'default', 'mount', 'constructor', '__proto__']
      .map(to => ({ 'hip-toss': { standing: 'side-top', clinch: to } })),
  ]) {
    assert.equal((await send('PUT', { ...draft, arenaEndsByStart: invalid }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  const simultaneous = await Promise.all([send('PUT', draft, token), send('PUT', draft, token)]);
  assert.deepEqual(simultaneous.map(res => res.status).sort(), [200, 409]);
  assert.deepEqual((await send('GET')).body, { ...draft, version: 1 });
  assert.equal((await send('PUT', { ...draft, arenaEndsByStart: {} }, token)).status, 409);
  const legacy = await send('PUT', { version: 1, availability: {}, arenaStarts: {}, arenaEnds: {} }, token);
  assert.deepEqual(legacy.body, { ...draft, arenaStarts: {}, arenaEnds: {}, version: 2 });
  const words = await send('PUT', { version: 2, blockedWords: ['spark'] }, token);
  assert.deepEqual(words.body.arenaEndsByStart, arenaEndsByStart);
  const roster = await send('PUT', { rivalVersion: 0, rivals: defaultNpcs }, token);
  assert.deepEqual(roster.body.arenaEndsByStart, arenaEndsByStart);
  const reset = await send('PUT', { version: 3, availability: {}, arenaEndsByStart: {} }, token);
  assert.deepEqual(reset.body, { ...roster.body, version: 4, arenaEndsByStart: {} });
  assert.deepEqual((await send('GET')).body, reset.body);
});

test('a full set of Academy position selections fits the bounded settings request', async () => {
  const { code, send } = settingsFixture();
  const { token } = (await send('POST', { code })).body;
  const roles = Object.keys(positionLabels);
  const draft = {
    version: 0,
    availability: Object.fromEntries(allMoves.map(({ id }) => [id, { arena: true, training: false, insights: false }])),
    arenaStarts: Object.fromEntries(allMoves.map(({ id }) => [id, roles])),
    arenaEnds: Object.fromEntries(allMoves.map(({ id }, index) => [id, roles[index % roles.length]])),
  };
  assert.ok(Buffer.byteLength(JSON.stringify(draft)) > 16 * 1024);
  assert.equal((await send('PUT', draft, token, undefined, { 'content-length': 64 * 1024 + 1 })).status, 413);
  assert.equal((await send('PUT', { ...draft, extra: 'á'.repeat(32768) }, token)).status, 413);
  assert.equal((await send('PUT', draft, token)).status, 200);
  assert.deepEqual((await send('GET')).body.arenaStarts, draft.arenaStarts);
  assert.deepEqual((await send('GET')).body.arenaEnds, draft.arenaEnds);

  const longest = roles.reduce((a, b) => a.length > b.length ? a : b);
  const arenaEndsByStart = Object.fromEntries(allMoves.map(({ id }, index) => [id,
    Object.fromEntries(roles.map(role => [role, index === 0 ? role : longest])),
  ]));
  const complete = { ...draft, version: 1, arenaEndsByStart };
  assert.ok(Buffer.byteLength(JSON.stringify(complete)) > 64 * 1024);
  assert.equal((await send('PUT', complete, token, undefined, { 'content-length': 128 * 1024 + 1 })).status, 413);
  assert.equal((await send('PUT', { ...complete, extra: 'á'.repeat(65536) }, token)).status, 413);
  assert.equal((await send('PUT', complete, token)).status, 200);
  assert.deepEqual((await send('GET')).body.arenaEndsByStart, arenaEndsByStart);
});

test('position-only overrides use the published catalog for new techniques after authentication', async () => {
  let reads = 0;
  const { code, send } = settingsFixture(async () => { reads++; return ['new-guard-pass']; });
  const { token } = (await send('POST', { code })).body;
  const draft = { version: 0, availability: {}, arenaStarts: { 'new-guard-pass': ['guard-top'] } };
  assert.equal((await send('PUT', draft)).status, 401);
  assert.equal(reads, 0);
  assert.equal((await send('PUT', draft, token)).status, 200);
  assert.equal(reads, 1);
  assert.deepEqual((await send('GET')).body.arenaStarts, draft.arenaStarts);
  assert.equal((await send('PUT', { ...draft, version: 1, arenaStarts: { unknown: ['standing'] } }, token)).status, 400);
  const endsOnly = { version: 1, availability: {}, arenaEnds: { 'new-guard-pass': 'mount-top' } };
  const before = reads;
  assert.equal((await send('PUT', endsOnly)).status, 401);
  assert.equal(reads, before);
  assert.equal((await send('PUT', endsOnly, token)).status, 200);
  assert.equal(reads, before + 1);
  assert.deepEqual((await send('GET')).body.arenaEnds, endsOnly.arenaEnds);
  assert.equal((await send('PUT', { ...endsOnly, version: 2, arenaEnds: { unknown: 'hold' } }, token)).status, 400);
  const perStart = { version: 2, availability: {}, arenaEndsByStart: { 'new-guard-pass': { 'guard-top': 'side-top' } } };
  const beforePerStart = reads;
  assert.equal((await send('PUT', perStart)).status, 401);
  assert.equal(reads, beforePerStart);
  assert.equal((await send('PUT', perStart, token)).status, 200);
  assert.equal(reads, beforePerStart + 1);
  assert.deepEqual((await send('GET')).body.arenaEndsByStart, perStart.arenaEndsByStart);
  const unknown = { ...perStart, version: 3, arenaEndsByStart: { unknown: { standing: 'hold' } } };
  assert.equal((await send('PUT', unknown, token)).status, 400);
});

test('only Admin can save a validated blocked list, independently of other shared settings', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const { token } = (await send('POST', { code })).body;
  const settings = {
    version: 0, availability: { 'hip-toss': { training: false } }, defaultArenaMode: 'legendary',
    arenaSeconds: { easy: 60, traditional: 40, legendary: 20 }, tournamentSeconds: 15,
    leaderboardWeights: { ...defaultLeaderboardWeights, match: 7 }, maxFightersPerAccount: 3,
  };
  assert.equal((await send('PUT', settings, token)).status, 200);
  const draft = { version: 1, blockedWords: ['spark', 'guard7'] };
  assert.equal((await send('PUT', draft)).status, 401);
  assert.equal((await send('PUT', draft, token, 'https://unrelated.invalid')).status, 403);
  const full = ['a', 'b'.repeat(28), ...Array.from({ length: 254 }, (_, i) => 'word' + i)];
  for (const blockedWords of [
    null, {}, 'word', [null], [1], [''], ['a.b'], ['a b'], ['Word'], ['spark', 'spark'],
    ['a'.repeat(29)], [...full, 'extra'],
  ]) {
    assert.equal((await send('PUT', { ...draft, blockedWords }, token)).status, 400);
  }
  assert.equal((await send('PUT', { ...draft, availability: {} }, token)).status, 400);
  assert.equal(fixture.writes, 1);
  const saves = await Promise.all([send('PUT', draft, token), send('PUT', draft, token)]);
  assert.deepEqual(saves.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual(saves.find(r => r.status === 200).body, { ...settings, ...draft, version: 2 });
  assert.equal((await send('PUT', draft, token)).status, 409);
  const legacy = await send('PUT', { version: 2, availability: {} }, token);
  assert.deepEqual(legacy.body, { ...settings, ...draft, availability: {}, version: 3 });
  assert.deepEqual((await send('GET')).body, legacy.body);
  assert.equal((await send('PUT', { version: 3, blockedWords: full }, token)).status, 200);
  assert.equal((await send('PUT', { version: 4, blockedWords: [] }, token)).status, 200);
  assert.deepEqual((await send('GET')).body, { ...legacy.body, version: 5, blockedWords: [] });
  assert.equal(fixture.writes, 5);
});

test('rival changes require an admin, a valid roster and an independent revision', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const first = (await send('GET')).body;
  assert.ok(!Object.hasOwn(first, 'rivals') && !Object.hasOwn(first, 'rivalVersion'));
  const draft = { rivals: defaultNpcs, rivalVersion: 0 };
  const { token } = (await send('POST', { code })).body;
  assert.equal((await send('PUT', draft)).status, 401);
  assert.equal((await send('PUT', draft, token + '0')).status, 401);
  assert.equal((await send('PUT', draft, token, 'https://unrelated.invalid')).status, 403);
  assert.equal((await send('PUT', draft, token, undefined, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await send('PUT', { ...draft, blockedWords: [] }, token)).status, 400);
  for (const rivalVersion of [undefined, null, false, -1, '0', 0.5, Number.MAX_SAFE_INTEGER]) {
    assert.equal((await send('PUT', { ...draft, rivalVersion }, token)).status, 400);
  }
  const [rival] = defaultNpcs;
  for (const rivals of [null, {}, [], [null], [rival, rival], [{ ...rival, name: ' ' }], [{ ...rival, difficulty: 999 }]]) {
    assert.equal((await send('PUT', { ...draft, rivals }, token)).status, 400);
  }
  assert.equal((await send('PUT', { ...draft, rivalVersion: 1 }, token)).status, 409);
  assert.equal(fixture.writes, 0);
  assert.deepEqual((await send('GET')).body, first);
  const firstPublish = await send('PUT', draft, token);
  assert.equal(firstPublish.status, 200);
  assert.deepEqual(firstPublish.body, { ...first, rivals: normalizeRivals(defaultNpcs), rivalVersion: 1 });
  const guest = await send('GET', undefined, undefined, 'https://www.jiuquest.com');
  assert.equal(guest.headers['Access-Control-Allow-Origin'], 'https://www.jiuquest.com');
  assert.deepEqual(guest.body, firstPublish.body);
  assert.equal((await send('PUT', draft, token)).status, 409);
  assert.equal(fixture.writes, 1);
});

test('roster saves and settings drafts preserve each other across stale copies and legacy clients', async () => {
  const { code, send } = settingsFixture();
  const { token } = (await send('POST', { code })).body;
  const settings = {
    version: 0, availability: { 'hip-toss': { arena: false } }, defaultArenaMode: 'legendary',
    arenaSeconds: { easy: 46, traditional: 31, legendary: 9 }, tournamentSeconds: 40,
    leaderboardWeights: { ...defaultLeaderboardWeights, win: 42 }, maxFightersPerAccount: 1,
  };
  const saved = await send('PUT', { ...settings, rivals: defaultNpcs, rivalVersion: 23 }, token);
  assert.deepEqual(saved.body, { ...settings, version: 1 });
  const first = await send('PUT', { rivals: defaultNpcs, rivalVersion: 0 }, token);
  assert.deepEqual(first.body, { ...saved.body, rivals: normalizeRivals(defaultNpcs), rivalVersion: 1 });
  const rivals = [{ ...defaultNpcs[1], name: '  Rio  ', privateData: 'discard-me' }];
  const roster = await send('PUT', { rivals, rivalVersion: 1 }, token);
  assert.deepEqual(roster.body, { ...saved.body, rivals: normalizeRivals(rivals), rivalVersion: 2 });
  assert.equal(roster.body.rivals[0].name, 'Rio');
  assert.ok(!Object.hasOwn(roster.body.rivals[0], 'privateData'));
  // The old draft still has the current settings version but an outdated roster.
  const published = await send('PUT', { ...first.body, defaultArenaMode: 'traditional' }, token);
  assert.deepEqual(published.body, { ...roster.body, defaultArenaMode: 'traditional', version: 2 });
  const legacy = await send('PUT', { version: 2, availability: {} }, token);
  assert.deepEqual(legacy.body, { ...published.body, availability: {}, version: 3 });
  assert.deepEqual((await send('GET')).body, legacy.body);
});

test('current name rules reject blocked rival edits and mask earlier names without losing the roster', async () => {
  const fixture = settingsFixture();
  const { send, code } = fixture;
  const { token } = (await send('POST', { code })).body;
  const rivals = [{ ...defaultNpcs[0], name: 'Spark' }, defaultNpcs[1]];
  const original = (await send('PUT', { rivals, rivalVersion: 0 }, token)).body;
  const block = { version: 0, blockedWords: ['spark'] };
  const masked = { ...original, ...block, version: 1, rivals: [{ ...rivals[0], name: 'Challenger' }, rivals[1]] };
  assert.deepEqual((await send('PUT', block, token)).body, masked);
  assert.deepEqual((await send('GET')).body, masked);
  assert.equal((await send('PUT', { rivals, rivalVersion: 1 }, token)).status, 400);
  assert.equal(fixture.writes, 2);
  const settings = { version: 1, availability: {}, defaultArenaMode: 'traditional' };
  const response = await send('PUT', settings, token);
  assert.deepEqual(response.body, { ...masked, ...settings, version: 2 });
  const restored = (await send('PUT', { version: 2, blockedWords: ['glow'] }, token)).body;
  assert.deepEqual(restored.rivals, original.rivals);
  assert.equal(restored.rivalVersion, 1);
  const changed = await send('PUT', { rivals: [rivals[0]], rivalVersion: 1 }, token);
  assert.deepEqual(changed.body, { ...restored, rivals: [rivals[0]], rivalVersion: 2 });
  assert.deepEqual((await send('GET')).body, changed.body);
});

test('the shared blob condition prevents overlapping roster and settings writes from losing edits', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const { token } = (await send('POST', { code })).body;
  const first = { rivals: defaultNpcs, rivalVersion: 0 };
  const second = { rivals: [defaultNpcs[1]], rivalVersion: 0 };
  const race = await Promise.all([send('PUT', first, token), send('PUT', second, token)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual((await send('GET')).body, race.find(r => r.status === 200).body);
  const edits = [{ version: 0, availability: {}, defaultArenaMode: 'traditional' }, { ...second, rivalVersion: 1 }];
  const concurrent = await Promise.all(edits.map(edit => send('PUT', edit, token)));
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
  assert.equal(fixture.writes, 2);
  const retry = await send('PUT', edits[concurrent.findIndex(r => r.status === 409)], token);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.version, 1);
  assert.equal(retry.body.defaultArenaMode, 'traditional');
  assert.equal(retry.body.rivalVersion, 2);
  assert.deepEqual(retry.body.rivals, normalizeRivals(second.rivals));
  assert.deepEqual((await send('GET')).body, retry.body);
});

test('roster writes allow up to 128 KiB and limits apply without a Content-Length', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const { token } = (await send('POST', { code })).body;
  const draft = { rivalVersion: 0, rivals: Array.from({ length: maxRivals }, (_, index) =>
    ({ ...defaultNpcs[0], id: 'npc-' + index })) };
  assert.ok(Buffer.byteLength(JSON.stringify(draft)) > 16 * 1024);
  assert.equal((await send('PUT', draft, token, undefined, { 'content-length': 128 * 1024 + 1 })).status, 413);
  assert.equal((await send('PUT', { ...draft, extra: 'á'.repeat(65536) }, token)).status, 413);
  assert.equal((await send('PUT', { version: 0, availability: {}, ...draft }, token)).status, 413);
  assert.equal((await send('POST', { code, ...draft })).status, 413);
  assert.equal(fixture.writes, 0);
  const saved = await send('PUT', draft, token);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.rivals.length, maxRivals);
  const legacy = await send('PUT', { version: 0, availability: {} }, token);
  assert.deepEqual(legacy.body, { ...saved.body, version: 1 });
});

test('Academy timers default on legacy saves and publish only complete, valid mode settings', async () => {
  assert.deepEqual(arenaModes, ['easy', 'traditional', 'legendary']);
  assert.deepEqual(defaultArenaSeconds, { easy: 30, traditional: 20, legendary: 10 });
  assert.equal(maxArenaSeconds, 120);
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const initial = (await send('GET')).body;
  assert.deepEqual(initial, { version: 0, availability: {}, ...defaultScoresAndTimers });
  const { token } = (await send('POST', { code })).body;
  const draft = { ...initial, arenaSeconds: { easy: 120, traditional: 27, legendary: 1 } };
  assert.equal((await send('PUT', draft)).status, 401);
  for (const arenaSeconds of [
    null, [], '30', {}, { easy: 30, traditional: 20 }, { ...defaultArenaSeconds, hard: 5 },
    ...[0, -1, 121, 2.5, '20', true, null].map(traditional => ({ ...defaultArenaSeconds, traditional })),
  ]) {
    assert.equal(validArenaSeconds(arenaSeconds), false);
    assert.equal((await send('PUT', { ...draft, arenaSeconds }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  const published = await send('PUT', draft, token);
  assert.equal(published.status, 200);
  assert.deepEqual(published.body, { ...draft, version: 1 });
  assert.deepEqual((await send('GET')).body, published.body);
  assert.equal((await send('PUT', initial, token)).status, 409);

  const legacyEdit = { version: 1, availability: { 'basic-punch': { arena: true } } };
  const response = await send('PUT', legacyEdit, token);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { ...defaultScoresAndTimers, ...legacyEdit, version: 2, arenaSeconds: draft.arenaSeconds });
  assert.deepEqual((await send('GET')).body, response.body);
  assert.equal(fixture.writes, 2);
});

test('Tournament uses a separate admin timer and older Academy editors preserve its value', async () => {
  const fixture = settingsFixture();
  const { send, code } = fixture;
  assert.equal(defaultTournamentSeconds, 30);
  assert.equal(storedTournamentSeconds(null), 30);
  assert.equal(storedTournamentSeconds({ arenaSeconds: { ...defaultArenaSeconds, easy: 7 } }), 30);
  assert.equal(validArenaMode('tournament'), false);
  const initial = (await send('GET')).body;
  assert.equal(initial.tournamentSeconds, 30);
  const { token } = (await send('POST', { code })).body;
  assert.equal((await send('PUT', { ...initial, tournamentSeconds: 8 })).status, 401);
  for (const tournamentSeconds of [null, false, [], {}, '', '20', -1, 0, 1.5, 121]) {
    assert.equal(storedTournamentSeconds({ tournamentSeconds }), 30);
    assert.equal((await send('PUT', { ...initial, tournamentSeconds }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  let version = 0;
  for (const tournamentSeconds of [1, 120, 37]) {
    const saved = await send('PUT', { version, availability: {}, tournamentSeconds }, token);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body, { ...initial, version: ++version, tournamentSeconds });
    assert.equal(storedTournamentSeconds(saved.body), tournamentSeconds);
  }
  assert.equal((await send('PUT', initial, token)).status, 409);
  const legacy = { version, availability: {}, arenaSeconds: { ...defaultArenaSeconds, easy: 45 } };
  const preserved = await send('PUT', legacy, token);
  assert.deepEqual(preserved.body, { ...initial, ...legacy, tournamentSeconds: 37, version: ++version });
  const { algorithm, categoryWeights } = defaultAdminSettings;
  const music = { activeTrackId: 'soundtrack', volume: 0.5, tracks: defaultMusicTracks };
  for (const fields of [{ outcome: { algorithm, categoryWeights } }, { music }]) {
    const response = await send('PUT', { version, ...fields }, token);
    assert.equal(response.status, 200);
    assert.equal(response.body.tournamentSeconds, 37);
    version++;
  }
  assert.equal((await send('GET')).body.tournamentSeconds, 37);
});

test('Academy starts on Easy until an admin publishes a mode, which older clients preserve', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const initial = (await send('GET')).body;
  assert.equal(initial.defaultArenaMode, 'easy');
  const draft = { ...initial, defaultArenaMode: 'legendary' };
  assert.equal((await send('PUT', draft)).status, 401);
  const { token } = (await send('POST', { code })).body;
  for (const mode of [null, false, 0, [], ['easy'], {}, '', 'Easy', 'hard', 'constructor']) {
    assert.equal(validArenaMode(mode), false);
    assert.equal((await send('PUT', { ...draft, defaultArenaMode: mode }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  const published = await send('PUT', draft, token);
  assert.equal(published.status, 200);
  assert.deepEqual(published.body, { ...draft, version: 1 });
  assert.deepEqual((await send('GET')).body, published.body);
  assert.equal((await send('PUT', initial, token)).status, 409);

  const legacyEdit = { version: 1, availability: {}, arenaSeconds: { easy: 45, traditional: 25, legendary: 15 } };
  const preserved = await send('PUT', legacyEdit, token);
  assert.equal(preserved.status, 200);
  assert.deepEqual(preserved.body, { ...defaultScoresAndTimers, ...legacyEdit, version: 2, defaultArenaMode: 'legendary' });
  const changed = await send('PUT', { version: 2, availability: {}, defaultArenaMode: 'traditional' }, token);
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body, { ...defaultScoresAndTimers, ...legacyEdit, version: 3, defaultArenaMode: 'traditional' });
  assert.deepEqual((await send('GET')).body, changed.body);
});

test('only Admin can publish a whole fighter limit and legacy drafts preserve it', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const initial = (await send('GET')).body;
  assert.equal(initial.maxFightersPerAccount, 2);
  const { token } = (await send('POST', { code })).body;
  assert.equal((await send('PUT', { ...initial, maxFightersPerAccount: 1 })).status, 401);
  for (const maxFightersPerAccount of [null, false, [], {}, '2', 0, -1, 1.5, 26]) {
    assert.equal((await send('PUT', { ...initial, maxFightersPerAccount }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  let version = 0;
  for (const maxFightersPerAccount of [1, 25, 3]) {
    const saved = await send('PUT', { ...initial, version, maxFightersPerAccount }, token);
    assert.equal(saved.status, 200);
    assert.deepEqual((await send('GET')).body, { ...initial, version: ++version, maxFightersPerAccount });
  }
  assert.equal((await send('PUT', initial, token)).status, 409);
  const legacy = await send('PUT', { version, availability: {} }, token);
  assert.equal(legacy.body.maxFightersPerAccount, 3);
  assert.deepEqual(legacy.body.leaderboardWeights, initial.leaderboardWeights);
});

test('leaderboard scoring defaults on legacy saves and requires complete, ordered admin weights', async () => {
  const fixture = settingsFixture();
  const { code, send } = fixture;
  const initial = (await send('GET')).body;
  const defaults = initial.leaderboardWeights;
  assert.deepEqual(defaults, defaultLeaderboardWeights);
  assert.deepEqual(Object.keys(leaderboardLabels).sort(), Object.keys(defaults).sort());
  assert.equal(validLeaderboardWeights(defaults), true);
  const draft = { ...initial, leaderboardWeights: {
    ...defaults, match: 0, belt: maxLeaderboardWeight, traditional: 1, legendary: 2,
  } };
  assert.equal((await send('PUT', draft)).status, 401);
  const { token } = (await send('POST', { code })).body;
  const { stripe, ...missingStripe } = defaults;
  for (const leaderboardWeights of [
    null, false, '20', [], {}, missingStripe, { ...missingStripe, other: stripe }, { ...defaults, extra: 2 },
    ...[-1, maxLeaderboardWeight + 1, 1.5, '20', true, null].map(rep => ({ ...defaults, rep })),
    ...[-1, maxLeaderboardWeight + 1, 1.5, '20', true, null].map(rivalDifficulty => ({ ...defaults, rivalDifficulty })),
    ...[-1, maxLeaderboardWeight + 1, 1.5, '20', true, null].map(lossRival => ({ ...defaults, lossRival })),
    { ...defaults, lossLegendary: 1, lossTraditional: 2 }, { ...defaults, lossTraditional: -1 },
    { ...defaults, traditional: 0 }, { ...defaults, legendary: defaults.traditional },
    { ...defaults, legendary: defaults.traditional - 1 },
  ]) {
    assert.equal(validLeaderboardWeights(leaderboardWeights), false);
    assert.deepEqual(storedLeaderboardWeights({ leaderboardWeights }), defaults);
    assert.equal((await send('PUT', { ...draft, leaderboardWeights }, token)).status, 400);
  }
  assert.equal(fixture.writes, 0);
  const published = await send('PUT', draft, token);
  assert.equal(published.status, 200);
  assert.deepEqual(published.body, { ...draft, version: 1 });
  assert.deepEqual((await send('GET')).body, published.body);
  assert.equal((await send('PUT', initial, token)).status, 409);
  const legacy = await send('PUT', { version: 1, availability: {}, defaultArenaMode: 'legendary' }, token);
  assert.equal(legacy.status, 200);
  assert.deepEqual(legacy.body, { ...draft, version: 2, defaultArenaMode: 'legendary' });
  assert.deepEqual((await send('GET')).body, legacy.body);
});

test('older admin editors preserve the published rival bonus, including zero', async () => {
  const { send, code } = settingsFixture();
  const { token } = (await send('POST', { code })).body;
  const { rivalDifficulty, ...legacy } = { ...defaultLeaderboardWeights, belt: 670 };
  assert.equal(rivalDifficulty, 1);
  assert.deepEqual(storedLeaderboardWeights({ leaderboardWeights: legacy }), { ...legacy, rivalDifficulty: 1 });
  let snapshot = (await send('GET')).body;
  for (const rate of [3, 0]) {
    const published = await send('PUT', { ...snapshot, leaderboardWeights: { ...legacy, rivalDifficulty: rate } }, token);
    assert.equal(published.status, 200);
    const older = await send('PUT', { ...published.body, leaderboardWeights: { ...legacy, belt: 700 } }, token);
    assert.equal(older.status, 200);
    snapshot = (await send('GET')).body;
    assert.deepEqual(snapshot.leaderboardWeights, { ...legacy, belt: 700, rivalDifficulty: rate });
  }
});

test('loss rates are published together, and older settings editors preserve all three rates', async () => {
  const { send, code } = settingsFixture();
  const { token } = (await send('POST', { code })).body;
  const { lossTraditional, lossLegendary, lossRival, ...previous } = { ...defaultLeaderboardWeights, rivalDifficulty: 3 };
  const { rivalDifficulty, ...original } = previous;
  assert.deepEqual([lossTraditional, lossLegendary, lossRival], [2, 4, 1]);
  assert.deepEqual(storedLeaderboardWeights({ leaderboardWeights: previous }), { ...defaultLeaderboardWeights, rivalDifficulty });
  assert.deepEqual(storedLeaderboardWeights({ leaderboardWeights: original }), defaultLeaderboardWeights);
  let snapshot = (await send('GET')).body;
  const publish = async leaderboardWeights => send('PUT', { ...snapshot, leaderboardWeights }, token);
  assert.equal((await publish({ ...previous, lossTraditional })).status, 400);
  for (const rates of [{ lossTraditional: 3, lossLegendary: 6, lossRival: 2 }, { lossTraditional: 0, lossLegendary: 0, lossRival: 0 }]) {
    for (const draft of [{ ...previous, ...rates }, previous, original]) {
      assert.equal((await publish(draft)).status, 200);
      snapshot = (await send('GET')).body;
      assert.deepEqual(snapshot.leaderboardWeights, { ...previous, ...rates });
    }
  }
});

test('a later Pages release can add move switches without another settings deployment', async () => {
  let reads = 0;
  const mock = async (url, options) => {
    reads++;
    assert.equal(url, 'https://jiuquest.com/move-ids.json');
    assert.equal(options.redirect, 'error');
    return Response.json(['hip-toss', 'new-guard-pass']);
  };
  const fixture = settingsFixture(() => publishedMoveIds(mock));
  const { code, send } = fixture;
  const { token } = (await send('POST', { code })).body;
  const availability = { 'new-guard-pass': { training: false, insights: false, arena: true } };
  const draft = { availability, version: 0 };
  assert.equal((await send('PUT', draft)).status, 401);
  assert.equal(reads, 0);
  assert.equal((await send('PUT', draft, token)).status, 200);
  assert.equal(reads, 1);
  assert.deepEqual((await send('GET')).body.availability, availability);
  assert.equal((await send('PUT', draft, token)).status, 409);
  for (const invalid of [{ unknown: {} }, { 'new-guard-pass': { arena: 2 } }, { 'new-guard-pass': { admin: true } }]) {
    assert.equal((await send('PUT', { availability: invalid, version: 1 }, token)).status, 400);
  }
  const before = reads;
  assert.equal((await send('PUT', { availability: {}, version: 1 }, token)).status, 200);
  assert.equal(reads, before);
  assert.equal(fixture.writes, 2);
  for (const invalid of [[], { arbitrary: true }, ['constructor'], ['not a slug'], ['__proto__'], ['hip-toss', 'hip-toss']]) {
    await assert.rejects(publishedMoveIds(async () => Response.json(invalid)), /Invalid game catalog/);
  }
  const unavailable = settingsFixture(() => publishedMoveIds(async () => new Response('', { status: 503 })));
  const login = (await unavailable.send('POST', { code: unavailable.code })).body;
  assert.equal((await unavailable.send('PUT', draft, login.token)).status, 503);
  assert.equal(unavailable.writes, 0);
});

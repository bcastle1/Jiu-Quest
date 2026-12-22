import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { moves, allMoves, starterMoves } from '../src/data/curriculum.js';
import {
  availabilityCatalog, moveSurfaces, hipTossStudy, preferredTechnique,
  isMoveVisible, updateAvailability, visibleBlueProgress,
} from '../src/moveAvailability.js';
import { gameplayClipViews } from '../src/unreal/gameplayClips.js';
import { unrealClipMoveId } from '../src/unreal/techniqueIds.js';
import { settingsHandler } from '../settings-service/handler.js';
import { getBeltStatus, isMoveUnlocked } from '../src/storage.js';

const catalog = Object.fromEntries(availabilityCatalog.map(m => [m.id, m.study ? ['training'] : moveSurfaces]));
const visible = (settings, surface) => allMoves.filter(m => isMoveVisible(settings, m, surface));

test('RotoEdge films define the initial catalog, with independent overrides per move', () => {
  const animated = allMoves.filter(move => ['fighter', 'opponent'].every(side =>
    gameplayClipViews(unrealClipMoveId(move.id), side, '').some(clip => clip.kind === 'film')));
  assert.equal(animated.length, 17);
  for (const surface of moveSurfaces) assert.deepEqual(visible({}, surface), animated);
  assert.ok(animated.some(move => move.id === 'straight-armlock-mount'));
  assert.ok(animated.some(move => move.id === 'purple-omoplata'));
  assert.ok(starterMoves.every(move => !animated.includes(move)));
  assert.equal(isMoveVisible({}, hipTossStudy, 'training'), true);
  assert.equal(isMoveVisible({}, hipTossStudy, 'arena'), false);
  for (const move of availabilityCatalog) {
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

test('hidden selections fall back inside their belt, then outside it, including empty pages', () => {
  const move = moves[0];
  const without = moves.slice(1);
  assert.equal(preferredTechnique(without, move.id, 'blue'), without[0]);
  assert.equal(preferredTechnique(starterMoves, move.id, 'blue'), starterMoves[0]);
  assert.equal(preferredTechnique([], move.id, 'blue'), undefined);
  const fighter = { progress: { [move.id]: 7 } };
  const rank = getBeltStatus(fighter);
  const hidden = updateAvailability({}, move, 'insights', false);
  assert.deepEqual(visibleBlueProgress(fighter, visible(hidden, 'insights')), { learned: 0, total: 15, percent: 0 });
  assert.deepEqual(visibleBlueProgress(fighter, []), { learned: 0, total: 0, percent: 0 });
  assert.equal(isMoveUnlocked(fighter, move), true);
  assert.equal(isMoveUnlocked({ progress: {} }, move), false);
  assert.deepEqual(getBeltStatus(fighter), rank);
});

test('shared settings enforce authentication, field validation and concurrent publishing', async () => {
  const salt = randomBytes(16).toString('hex');
  const code = randomBytes(20).toString('hex');
  const env = {
    ADMIN_SESSION_KEY: randomBytes(32).toString('hex'),
    ADMIN_CODE_VERIFIER: salt + ':' + pbkdf2Sync(code, salt, 600000, 32, 'sha256').toString('hex'),
  };
  let state = { snapshot: { availability: {}, version: 0 } };
  let writes = 0;
  const handler = settingsHandler({
    env, catalog, read: async () => state,
    write: async (snapshot, etag) => {
      if (state.etag !== etag) return false;
      state = { snapshot, etag: String(++writes) };
      return true;
    },
  });
  const send = async (method, body, token, origin = 'https://jiuquest.com') => {
    const headers = { origin, authorization: 'Bearer ' + token, 'content-type': 'application/json' };
    const result = { headers: {} };
    await handler({ method, body, headers }, {
      setHeader(key, value) { result.headers[key] = value; },
      status(value) { result.status = value; return this; },
      json(payload) { result.body = payload; },
      end() {},
    });
    return result;
  };
  const preflight = await send('OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers['Access-Control-Allow-Origin'], 'https://jiuquest.com');
  assert.equal((await send('POST', { code }, null, 'https://unrelated.invalid')).status, 403);
  assert.equal((await send('POST', { code: 'wrong' })).status, 401);
  const { token } = (await send('POST', { code })).body;
  assert.ok(token);
  const draft = { version: 0, availability: { 'basic-punch': { arena: false, training: true } } };
  assert.equal((await send('PUT', draft)).status, 401);
  assert.equal((await send('PUT', draft, token + '0')).status, 401);
  for (const availability of [null, [], { bad: {} }, { 'hip-toss': { arena: true } }, { 'basic-punch': { arena: 1 } }, { constructor: {} }]) {
    assert.equal((await send('PUT', { version: 0, availability }, token)).status, 400);
  }
  assert.equal(writes, 0);
  const simultaneous = await Promise.all([send('PUT', draft, token), send('PUT', draft, token)]);
  assert.deepEqual(simultaneous.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual((await send('GET')).body, { ...draft, version: 1 });
  assert.equal((await send('PUT', draft, token)).status, 409);
  assert.equal((await send('PUT', { version: 1, availability: {} }, token)).status, 200);
  assert.deepEqual((await send('GET')).body, { version: 2, availability: {} });
  assert.equal(writes, 2);
});

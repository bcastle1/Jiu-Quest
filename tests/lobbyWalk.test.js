import assert from 'node:assert/strict';
import test from 'node:test';
import { atDesk, facingScreen, lobbyState, lobbyView, stepLobby } from '../src/unreal/lobbyWalk.js';

function hold(player, keys, frames = 90) {
  const input = { forward: 0, right: 0, ...keys };
  for (let i = 0; i < frames; i++) stepLobby(player, input, 1 / 60);
  return input;
}

test('travel follows the camera, with the same speed along diagonals', () => {
  const straight = lobbyState(), diagonal = lobbyState();
  hold(straight, { forward: 1 });
  hold(diagonal, { forward: 1, right: 1 });
  assert.ok(Math.abs(Math.hypot(diagonal.x, diagonal.z - 420) - (420 - straight.z)) < .01);
  const side = lobbyState();
  side.yaw = Math.PI / 2;
  hold(side, { forward: 1 });
  assert.ok(side.x > 300 && Math.abs(side.z - 420) < .01);
  hold(side, { forward: -1 });
  assert.ok(side.x < 120);
});

test('desk blocks the player from every approach and can only be used up close', () => {
  const p = lobbyState();
  assert.equal(atDesk(p), false);
  hold(p, { forward: 1 }, 380);
  assert.equal(p.z, -486);
  assert.equal(p.forward, 0);
  assert.ok(atDesk(p));
  hold(p, { right: 1 }, 120);
  hold(p, { forward: 1 }, 150);
  hold(p, { right: -1 }, 100);
  assert.equal(p.x, 294);
  assert.equal(p.z, -715);
  assert.equal(atDesk(p), false);
});

test('jump lands on the mat and cannot restart in the air', () => {
  const p = lobbyState();
  hold(p, { jump: true }, 21);
  assert.ok(p.y > 58 && p.y < 62);
  hold(p, { jump: true }, 1);
  assert.ok(p.vertical < 0);
  hold(p, {}, 30);
  assert.equal(p.y, 0);
  assert.equal(p.vertical, 0);
});

test('camera finds either destination from the mat and clears its turn target', () => {
  const p = { ...lobbyState(), x: 665, z: 28 };
  assert.equal(hold(p, { focus: 'board' }).focus, null);
  assert.ok(facingScreen(p));
  const phone = lobbyView(p, .46), desktop = lobbyView(p, 1.6);
  assert.ok(phone.eye[0] < desktop.eye[0]);
  assert.ok(phone.aim[1] > 200);
  assert.equal(hold(p, { focus: 'desk' }).focus, null);
  assert.ok(!facingScreen(p));
  assert.ok(Math.abs(p.yaw - Math.atan2(-p.x, p.z + 559)) < .001);
});

test('camera stays inside the walls, clear of the fighter and above the desk', () => {
  for (const x of [-765, 0, 765]) for (const z of [-486, 0, 715]) {
    for (let i = 0; i < 24; i++) {
      const player = { ...lobbyState(), x, z, yaw: i * Math.PI / 12 };
      const { eye, aim, hfov } = lobbyView(player, .46);
      assert.ok([...eye, ...aim, hfov].every(Number.isFinite));
      assert.ok(Math.abs(eye[0]) <= 821.01 && Math.abs(eye[2]) <= 768.01 && eye[1] >= 190);
      assert.ok(Math.hypot(eye[0] - x, eye[1] - 178, eye[2] - z) > 85);
    }
  }
});

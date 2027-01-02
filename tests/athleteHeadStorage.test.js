import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createHeadStage, SCENES } from '../tools/build_unreal_athlete_heads.mjs';

const folders = Object.values(SCENES).map(scene => scene.folder);
const read = file => fs.readFileSync(file, 'utf8');
function write(file, bytes) {
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

function fixture(t) {
  const temp = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'jq-head-test-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const site = join(temp, 'public');
  const data = join(temp, 'src/options.data.js');
  const pins = join(temp, 'src/options.pins.js');
  const stage = createHeadStage(site, data);
  write(data, 'old data');
  write(pins, 'old pins');
  for (const folder of folders) {
    write(join(site, folder, 'draft'), 'private');
    write(join(site, folder + '.building/draft'), 'unfinished');
    write(join(stage.root, folder, 'new'), 'render');
  }
  return { site, data, pins, stage };
}

test('head publication preserves previous assets, modules and incomplete runs outside the fresh build', t => {
  const { site, data, pins, stage } = fixture(t);
  assert.notEqual(createHeadStage(site, data).root, stage.root);
  stage.publish('data', 'pins');
  for (const folder of folders) {
    assert.equal(read(join(stage.previous, folder, 'draft')), 'private');
    assert.equal(read(join(site, folder + '.building/draft')), 'unfinished');
    assert.deepEqual(fs.readdirSync(join(site, folder)), ['new']);
  }
  assert.equal(read(data), 'data');
  assert.equal(read(pins), 'pins');
  assert.equal(read(join(stage.previous, 'heads.data.js')), 'old data');
  assert.equal(read(join(stage.previous, 'heads.pins.js')), 'old pins');
});

test('a failure promoting the last module restores all prior outputs and keeps the fresh build', t => {
  const { site, data, pins, stage } = fixture(t);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === join(stage.root, 'heads.pins.js')) throw new Error('locked');
    rename(from, to);
  });
  assert.throws(() => stage.publish('data', 'pins'), /locked/);
  assert.equal(read(data), 'old data');
  assert.equal(read(pins), 'old pins');
  for (const folder of folders) {
    assert.equal(read(join(site, folder, 'draft')), 'private');
    assert.equal(read(join(stage.root, folder, 'new')), 'render');
  }
});

test('a hardlinked module stops publication before the first asset changes', t => {
  const { site, pins, stage } = fixture(t);
  fs.linkSync(pins, pins + '.private');
  assert.throws(() => stage.publish('data', 'pins'), /Unsafe head output/);
  for (const folder of folders) assert.equal(read(join(site, folder, 'draft')), 'private');
  assert.equal(read(pins), 'old pins');
});

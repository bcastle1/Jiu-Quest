import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import registry from '../unreal/ArmbarWeb/Tools/rotoedge.json' with { type: 'json' };
import studies from '../src/unreal/techniqueStudies.json' with { type: 'json' };

test('the published study index contains every registered pair and its exact lesson metadata', () => {
  assert.equal(Object.hasOwn(registry, 'straight-armlock-mount'), false, 'the mounted arm lock is authored separately');
  assert.deepEqual(studies.map(row => row.slug).sort(), Object.keys(registry).sort());
  const folders = new Set();
  for (const { slug, title, technique, ...media } of studies) {
    const entry = registry[slug];
    assert.equal(entry.title, title, slug);
    assert.deepEqual(entry.technique, technique, slug);
    assert.match(entry.folder, /\S/);
    assert.ok(!folders.has(entry.folder), entry.folder);
    folders.add(entry.folder);
    assert.ok([1, 2].includes(entry.performer), slug);
    assert.ok(!Object.hasOwn(media, 'folder') && !Object.hasOwn(media, 'performer'), slug);
  }
  assert.equal(registry['hip-toss'].performer, 1);
  assert.equal(registry['elbow-escape-fish-hook'].performer, 2);
});

// Isolate the importer from site packages. No NumPy, private archives or Unreal installation needed.
test('the Python importer preserves a partial delivery and rejects incomplete study builds', t => {
  const options = { cwd: new URL('../unreal/ArmbarWeb/Tools/', import.meta.url), encoding: 'utf8', windowsHide: true };
  const launchers = process.env.PYTHON ? [[process.env.PYTHON]] : [['python3'], ['python'], ['py', '-3']];
  const python = launchers.find(([exe, ...args]) => spawnSync(exe,
    [...args, '-I', '-S', '-c', 'import sys; sys.exit(sys.version_info < (3, 9))'], options).status === 0);
  if (!python) return t.skip('Set PYTHON to a Python 3.9+ interpreter to run the archive checks.');

  const source = String.raw`
import io, json, sys, unittest
from zipfile import ZipFile
sys.path.insert(0, '.')
from rotoedge import REGISTRY, archive_pairs, merge_takes, study_index

published = json.load(sys.stdin.buffer)
previous = [dict(slug=row['slug'], frames=row['frames'], performer='white') for row in published]
assert study_index(previous, 24) == published
slug = 'test-revision'
marker = dict(REGISTRY['hip-toss']['technique'], scenario='New lesson marker')
registry = {**REGISTRY, slug: dict(folder='Revision', title='Revision', performer=2, technique=marker)}

def delivery(folder, version, actors=(1, 2)):
    data = io.BytesIO()
    with ZipFile(data, 'w') as archive:
        for actor in actors:
            archive.writestr(f'{folder}_anim_v{version}/FBX/char_{actor}_unrelated.fbx', b'')
    return data

older = delivery('Revision', 1)
latest = delivery('Revision', 2)
pairs = dict(archive_pairs([older, latest, delivery('Straight_Arm_Lock_Mount', 1)], registry))
assert set(pairs) == {slug}
assert pairs[slug][0] == (latest, 'Revision_anim_v2/FBX/char_2_unrelated.fbx')
assert pairs[slug][1] == (latest, 'Revision_anim_v2/FBX/char_1_unrelated.fbx')
reject = unittest.TestCase().assertRaises
with reject(ValueError):
    dict(archive_pairs([older, delivery('Revision', 2, (1,))], registry))
with reject(ValueError):
    dict(archive_pairs([latest, latest], registry))

revision = dict(slug=slug, frames=123, performer='white')
reject(ValueError, study_index, previous, 24, registry)
reject(ValueError, study_index, [revision], 24, registry)
reject(ValueError, study_index, [*previous, revision, revision], 24, registry)
reject(ValueError, merge_takes, previous, [revision, revision])
merged = merge_takes(previous, [revision])
revised = merge_takes(merged, [dict(revision, frames=125)])
result = study_index(revised, 24, registry)
assert [row for row in result if row['slug'] != slug] == published
new, = [row for row in result if row['slug'] == slug]
assert new['title'] == 'Revision' and new['frames'] == 125 and new['technique'] == marker
assert 'folder' not in new and 'performer' not in new
`;
  const [exe, ...args] = python;
  const result = spawnSync(exe, [...args, '-I', '-B', '-S', '-c', source], { ...options, input: JSON.stringify(studies) });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
});

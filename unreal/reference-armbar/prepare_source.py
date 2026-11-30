"""Reduce a paired JiuQuest GLB to two body meshes without changing motion.

Offline only: no Unreal process, imports, network, or original-file writes.
"""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import struct


def require(value, message):
    if not value:
        raise ValueError(message)


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def read_glb(path):
    raw = Path(path).read_bytes()
    require(struct.unpack_from('<4sII', raw) == (b'glTF', 2, len(raw)), 'Invalid GLB2')
    chunks, offset = {}, 12
    while offset < len(raw):
        size, kind = struct.unpack_from('<II', raw, offset)
        chunks[kind] = raw[offset + 8:offset + 8 + size]
        offset += size + 8
    return json.loads(chunks[0x4e4f534a]), chunks[0x004e4942]


def accessor_rows(doc, binary, index):
    accessor = doc['accessors'][index]
    require('sparse' not in accessor, 'Sparse accessors require a separate reducer')
    counts = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
    formats = {5120: 'b', 5121: 'B', 5122: 'h', 5123: 'H', 5125: 'I', 5126: 'f'}
    fmt = '<' + formats[accessor['componentType']] * counts[accessor['type']]
    size = struct.calcsize(fmt)
    view = doc['bufferViews'][accessor['bufferView']]
    start = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
    stride = view.get('byteStride', size)
    return [struct.unpack_from(fmt, binary, start + i * stride) for i in range(accessor['count'])]


def motion_signature(doc, binary):
    parents = {child: i for i, node in enumerate(doc['nodes']) for child in node.get('children', [])}
    labels, hierarchies = {}, {}
    for role in ('Attacker', 'Defender'):
        skin = next(s for s in doc['skins'] if s['name'] == 'JQ_' + role + '_Rig')
        require(len(skin['joints']) == 65, 'Expected existing 65-joint source rig')
        hierarchies[role] = []
        for index in skin['joints']:
            node = doc['nodes'][index]
            labels[index] = role + '/' + node['name']
            hierarchies[role].append({'name': node['name'],
                'parent': doc['nodes'][parents[index]]['name'] if index in parents else None,
                'translation': node.get('translation', [0, 0, 0]),
                'rotation': node.get('rotation', [0, 0, 0, 1]),
                'scale': node.get('scale', [1, 1, 1])})
    for i, node in enumerate(doc['nodes']):
        if node.get('name') in ('JQ_Attacker', 'JQ_Defender', 'JQ_Attacker_Rig', 'JQ_Defender_Rig', 'JQ_Pair'):
            labels[i] = node['name']
    require(len(doc['animations']) == 1, 'Expected one paired animation')
    animation = doc['animations'][0]
    channels = {}
    for channel in animation['channels']:
        index = channel['target']['node']
        if index not in labels:
            continue
        sampler = animation['samplers'][channel['sampler']]
        label = labels[index] + ':' + channel['target']['path']
        require(label not in channels, 'Duplicate semantic animation channel')
        channels[label] = {'interpolation': sampler.get('interpolation', 'LINEAR'),
            'times': accessor_rows(doc, binary, sampler['input']),
            'values': accessor_rows(doc, binary, sampler['output'])}
    return {'hierarchies': hierarchies, 'channels': channels}


def reduce_source(source, output):
    original, binary = read_glb(source)
    before = motion_signature(original, binary)
    doc = copy.deepcopy(original)
    nodes = doc['nodes']
    parents = {child: i for i, node in enumerate(nodes) for child in node.get('children', [])}
    bodies = [i for i, n in enumerate(nodes) if n.get('name') in ('JQ_Attacker_Body', 'JQ_Defender_Body')]
    require(len(bodies) == 2, 'Missing paired body meshes')
    keep = set(bodies)
    for skin in doc['skins']:
        keep.update(skin['joints'])
        if 'skeleton' in skin:
            keep.add(skin['skeleton'])
    for index in tuple(keep):
        while index in parents:
            index = parents[index]
            keep.add(index)
    node_map = {old: new for new, old in enumerate(sorted(keep))}
    mesh_map = {nodes[i]['mesh']: new for new, i in enumerate(bodies)}
    doc['meshes'] = [doc['meshes'][nodes[i]['mesh']] for i in bodies]
    for node_index, mesh in zip(bodies, doc['meshes']):
        mesh['name'] = nodes[node_index]['name']
        for primitive in mesh['primitives']:
            primitive.pop('material', None)
            primitive.pop('extensions', None)
            require('targets' not in primitive, 'Morph targets need explicit review')
            primitive['attributes'] = {k: v for k, v in primitive['attributes'].items()
                                       if k in ('POSITION', 'NORMAL', 'JOINTS_0', 'WEIGHTS_0', 'JOINTS_1', 'WEIGHTS_1')}
    doc['nodes'] = [nodes[i] for i in sorted(keep)]
    for node in doc['nodes']:
        if 'children' in node:
            node['children'] = [node_map[i] for i in node['children'] if i in keep]
        if 'mesh' in node:
            require(node['mesh'] in mesh_map, 'Unexpected retained visual mesh')
            node['mesh'] = mesh_map[node['mesh']]
    for scene in doc['scenes']:
        scene['nodes'] = [node_map[i] for i in scene['nodes'] if i in keep]
    for skin in doc['skins']:
        skin['joints'] = [node_map[i] for i in skin['joints']]
        if 'skeleton' in skin:
            skin['skeleton'] = node_map[skin['skeleton']]
    for animation in doc['animations']:
        animation['channels'] = [c for c in animation['channels'] if c['target']['node'] in keep]
        used = sorted({c['sampler'] for c in animation['channels']})
        sampler_map = {old: new for new, old in enumerate(used)}
        animation['samplers'] = [animation['samplers'][i] for i in used]
        for channel in animation['channels']:
            channel['target']['node'] = node_map[channel['target']['node']]
            channel['sampler'] = sampler_map[channel['sampler']]
    used_accessors = set()
    for mesh in doc['meshes']:
        for primitive in mesh['primitives']:
            used_accessors.update(primitive['attributes'].values())
            if 'indices' in primitive:
                used_accessors.add(primitive['indices'])
    used_accessors.update(s['inverseBindMatrices'] for s in doc['skins'])
    for animation in doc['animations']:
        for sampler in animation['samplers']:
            used_accessors.update((sampler['input'], sampler['output']))
    acc_map = {old: new for new, old in enumerate(sorted(used_accessors))}
    doc['accessors'] = [doc['accessors'][i] for i in sorted(used_accessors)]
    for mesh in doc['meshes']:
        for primitive in mesh['primitives']:
            primitive['attributes'] = {k: acc_map[v] for k, v in primitive['attributes'].items()}
            if 'indices' in primitive:
                primitive['indices'] = acc_map[primitive['indices']]
    for skin in doc['skins']:
        skin['inverseBindMatrices'] = acc_map[skin['inverseBindMatrices']]
    for animation in doc['animations']:
        for sampler in animation['samplers']:
            sampler['input'], sampler['output'] = acc_map[sampler['input']], acc_map[sampler['output']]
    used_views = sorted({a['bufferView'] for a in doc['accessors']})
    view_map = {old: new for new, old in enumerate(used_views)}
    old_views = doc['bufferViews']
    doc['bufferViews'], packed = [], bytearray()
    for i in used_views:
        view = copy.deepcopy(old_views[i])
        require(view['buffer'] == 0, 'External buffer unsupported')
        while len(packed) % 4:
            packed.append(0)
        offset = view.get('byteOffset', 0)
        payload = binary[offset:offset + view['byteLength']]
        view['byteOffset'] = len(packed)
        packed.extend(payload)
        doc['bufferViews'].append(view)
    for accessor in doc['accessors']:
        accessor['bufferView'] = view_map[accessor['bufferView']]
    for key in ('materials', 'textures', 'images', 'samplers', 'extensionsUsed', 'extensionsRequired', 'extensions'):
        doc.pop(key, None)
    doc['buffers'] = [{'byteLength': len(packed)}]
    after = motion_signature(doc, packed)
    require(before == after, 'Reduction changed skeleton or paired motion')
    raw_json = json.dumps(doc, separators=(',', ':')).encode('utf-8')
    raw_json += b' ' * (-len(raw_json) % 4)
    packed += b'\0' * (-len(packed) % 4)
    raw = struct.pack('<4sII', b'glTF', 2, 28 + len(raw_json) + len(packed))
    raw += struct.pack('<II', len(raw_json), 0x4e4f534a) + raw_json
    raw += struct.pack('<II', len(packed), 0x004e4942) + packed
    with Path(output).open('xb') as stream:
        stream.write(raw)
    require(motion_signature(*read_glb(output)) == before, 'Written source motion mismatch')
    roles = {}
    for role in ('Attacker', 'Defender'):
        channels = {k: v for k, v in before['channels'].items()
                    if k.startswith(role + '/') or k.startswith('JQ_' + role + ':')}
        roles[role] = {'firstKeySeconds': min(v['times'][0][0] for v in channels.values()),
            'lastKeySeconds': max(v['times'][-1][0] for v in channels.values()),
            'hierarchy': before['hierarchies'][role], 'channelCount': len(channels)}
    return {'source': str(Path(source).resolve()), 'sourceSha256': digest(source),
        'reducedSource': str(Path(output).resolve()), 'reducedSha256': digest(output),
        'bytesBefore': Path(source).stat().st_size, 'bytesAfter': len(raw), 'roles': roles,
        'skeletalAndParentMotionExact': True, 'visualMeshesKept': 2,
        'sourceMotionSha256': hashlib.sha256(json.dumps(before, sort_keys=True).encode()).hexdigest()}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--version', default='v1')
    parser.add_argument('--native-project', type=Path,
        default=Path(r'C:\Users\erikc\JQRuntime\PackBTechniqueAuthor_20261111'),
        help='Existing native project directory; only the new armbar namespace is saved')
    args = parser.parse_args()
    require(args.source.is_file() and args.source.suffix.lower() == '.glb', 'GLB source required')
    require(not args.output.exists(), 'Output folder exists; preserve earlier evidence')
    require(args.version.isalnum() and args.version.startswith('v'), 'Version must be v plus letters/digits')
    require((args.native_project / 'JQCharacterControl.uproject').is_file(), 'Native project is missing')
    args.output.mkdir(parents=True)
    reduced = args.output / 'straight_armlock_mount.glb'
    manifest = reduce_source(args.source, reduced)
    target = json.loads((Path(__file__).parent / 'target-config.json').read_text(encoding='utf-8-sig'))
    plan = {'schemaVersion': 1, 'moveId': 'straight_armlock_mount', 'version': args.version,
        'nativeProject': str(args.native_project.resolve()),
        'outputRoot': '/Game/ReferenceArmbar_20261129/' + args.version,
        'evidenceRoot': str(args.output.resolve()), 'source': manifest, **target,
        'nativeImported': False, 'contactAccepted': False, 'renderAccepted': False,
        'helperHashes': {p.name: digest(p) for p in Path(__file__).parent.glob('*.py')}}
    (args.output / 'plan.json').write_text(json.dumps(plan, indent=2) + '\n')
    print(json.dumps({'plan': str(args.output / 'plan.json'), 'source': manifest}, indent=2))


if __name__ == '__main__':
    main()

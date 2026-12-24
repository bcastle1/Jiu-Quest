"""Bake local sleeve offsets after the standard elbow bend, in Unreal centimetres.
Run python unreal/ArmbarWeb/Tools/fit_elbow_contacts.py at the repository root
before compiling Unreal and capturing the films. Only the listed fabric patches
can move. The original palette, fingers, timing and camera are read-only.
"""
import gzip
import json
from pathlib import Path
import subprocess
from types import SimpleNamespace

import clarabel
import numpy as np
from scipy import sparse

from gi_collar import sleeve_panels
from gi_grips import Rows, Shape, Surface, limits, neighbors, sections
from pack_armbar import VERTEX

# Actor, arm, frames to fit. Include eight frames on each side for easing.
CONTACTS = {
    'take-elevator-sweep': [(1, -1, [96, 97])],
    'take-guillotine-defense': [(0, 1, [208])],
    'take-hip-toss': [(0, 1, [14, 27]), (1, -1, [28])],
    'take-kimura-guard': [(1, -1, [61])],
    'take-trap-roll-escape': [(1, 1, [27]), (1, -1, [87, 88, 89, 90, 91])],
}
files = json.loads(Path('src/unreal/studyAssets.json').read_text())
source = Path('src/unreal/sleeveBend.js')
output = Path(__file__).resolve().parents[1] / 'Source/ArmbarWeb/SleeveContacts.inl'


def read(key):
    return gzip.decompress((Path('public/assets/study-cast') / files[key]).read_bytes())


def mesh(key):
    data = read(key)
    count = int.from_bytes(data[:4], 'little')
    return (np.frombuffer(data, VERTEX, offset=8, count=count),
            np.frombuffer(data, '<u4', offset=8 + count * VERTEX.itemsize).reshape(-1, 3))


# Evaluate the same bend as the game on both dressed athletes.
JS = """
import {readFileSync, writeFileSync} from 'node:fs';
const {sleeveBend} = await import(process.argv[1]);
const count = Number(process.argv[2]), data = readFileSync(0);
const cloth = new Float32Array(data.buffer, data.byteOffset, count*13);
const joints = new Uint16Array(data.buffer, data.byteOffset, count*26);
const pose = new Float32Array(data.buffer, data.byteOffset+count*52, (data.length-count*52)/4);
const frames = pose.length / (134*12);
const out = new Float32Array(frames*2*count*3);
let i = 0;
for (let actor=0; actor<2; actor++) for (let f=0; f<frames; f++) {
  const base = (f*134+actor*65)*12;
  const left = sleeveBend(pose,base,1), right = sleeveBend(pose,base,-1);
  for (let k=0; k<count; k++, i+=3) {
    const r = 13*k, x = cloth[r], y = cloth[r+1], z = cloth[r+2];
    for (let axis=0; axis<3; axis++) {
      let q = 0;
      for (let j=0; j<4; j++) {
        const a = base+joints[26*k+14+j]*12+4*axis;
        q += cloth[r+9+j]*(x*pose[a]+y*pose[a+1]+z*pose[a+2]+pose[a+3]);
      }
      out[i+axis] = q;
    }
    (x>0?left:right).adjust(x,out,i,y,z);
  }
}
writeFileSync(1, Buffer.from(out.buffer));
"""


def smooth(t):
    u = t.clip(0, 1)
    return u * u * (3 - 2 * u)


def step(rows, count, width, iteration):
    # Keep only the active fabric translations from the grip solver.
    matrix, b = rows.system(count * 48)
    matrix = matrix[:, (48 * np.arange(count)[:, None] + np.arange(6-width, 6)).ravel()]
    eye = sparse.eye(count, format='csr')
    speed = eye[1:] - eye[:-1]
    accel = speed[1:] - speed[:-1]
    cost = eye + 5 * speed.T @ speed + 15 * accel.T @ accel
    space = sparse.eye(3) if width == 3 else sparse.kron([[2., -1.], [-1., 2.]], sparse.eye(3))
    slack = sparse.eye(len(b))
    q = sparse.block_diag((sparse.kron(cost, space), (180, 2000, 20000)[min(2, iteration)] * slack))
    c = sparse.hstack((-matrix, -slack), format='csc')
    options = clarabel.DefaultSettings()
    options.verbose = False
    options.max_threads = 1
    result = clarabel.DefaultSolver(sparse.triu(q, format='csc'), np.zeros(q.shape[0]), c, -b,
                                    [clarabel.NonnegativeConeT(len(b))], options).solve()
    if result.status not in (clarabel.SolverStatus.Solved, clarabel.SolverStatus.AlmostSolved):
        raise RuntimeError(result.status)
    return np.asarray(result.x[:count*width]).reshape(count, width)


def fit(name, actor, side, keys):
    data = read(name)
    count = int.from_bytes(data[8:12], 'little')
    active = np.unique(np.add.outer(keys, np.arange(-8, 9)).clip(0, count-1))
    pose = np.frombuffer(data, '<f4', offset=104+count*16).reshape(count, 134, 3, 4)[active]
    raw = subprocess.check_output(['node', '--input-type=module', '-e', JS, source.resolve().as_uri(), str(len(coat))],
                                  input=coat.tobytes() + pose.tobytes())
    pair = np.frombuffer(raw, '<f4').reshape(2, len(active), len(coat), 3)
    other = 1 - actor
    targets = (Shape(sleeves, pair[other]), Shape(hands, hands.sample(pose[:, other*65:])))
    band = smooth((abs(x)-25)/8) * smooth((63-abs(x))/7) * (side*x > 0)
    # At the Trap & Roll grip the hand and cuff enclose opposite sides of the elbow.
    split = name == 'take-trap-roll-escape' and actor == 1 and side < 0
    t = smooth((abs(x)-46.4)/8) if split else np.ones_like(x)
    blend = np.c_[band*(1-t), band*t, np.zeros_like(x)]
    moving = SimpleNamespace(ranges=[g for g in sleeves.ranges if band[g].any()],
                             blend=blend, fore=np.ones_like(x))
    weights = blend[:, (0 if split else 1):2]
    delta = np.zeros((count, weights.shape[1]*3))
    for i in range(6):
        offset = weights @ delta[active].reshape(len(active), -1, 3)
        points = pair[actor] + offset.astype('f')
        cloth = Shape(moving, points, 0, np.zeros((len(active), 3)))
        cloth.opening = False
        rows = Rows()
        rows.frames, rows.residual, rows.precise = active, np.zeros(count), True
        for target in targets:
            limits(cloth, target, neighbors(cloth, target, .55), rows, None, clearance=.007)
        available = np.flatnonzero(band > 0)
        lowest = available[points[:, available, 2].argmin(1)]
        jac = np.zeros((len(active), 4, 3))
        jac[:, :3, 2] = blend[lowest]
        frame = np.arange(len(active))
        rows.add(frame, -2.54 - points[frame, lowest, 2], (0, jac))
        delta += step(rows, count, delta.shape[1], i)
        if i and rows.residual.max() < .007:
            break
    delta = np.round(delta, 3) + 0.
    return [actor, side, [[int(f), *delta[f].tolist()] for f in active if np.linalg.norm(delta[f]) >= .003]]


if __name__ == '__main__':
    coat, triangles = mesh('jacket')
    use = sleeve_panels(coat['position'], triangles)
    triangles = np.cumsum(use)[triangles[use[triangles[:, 0]]]] - 1
    coat = coat[use]
    x = coat['position'][:, 0]
    cell = np.floor(x[triangles].mean(1)/2.8)
    sleeves = SimpleNamespace(ranges=[np.unique(triangles[cell == i]) for i in np.unique(cell)])
    body, triangles = mesh('body')
    triangles = triangles[(abs(body['position'][triangles, 0]) > 50).any(1)]
    cells = np.floor(body['position'][triangles].mean(1)/2.)
    groups = np.unique(cells, axis=0, return_inverse=True)[1].ravel()
    hands = Surface(sections(body, triangles, groups))
    result = {name: [fit(name, *window) for window in windows] for name, windows in CONTACTS.items()}
    lines = []
    for name, groups in result.items():
        for actor, side, rows in groups:
            for frame, *offset in rows:
                both = offset * 2 if len(offset) == 3 else offset
                values = ','.join(format(value, 'g') for value in both)
                lines.append('{"%s",%d,%d,%d,%s},' % (name.removeprefix('take-'), actor, side, frame, values))
    output.write_text('\n'.join(lines) + '\n', encoding='utf-8', newline='\n')

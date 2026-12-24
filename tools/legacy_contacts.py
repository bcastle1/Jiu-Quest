"""Offline Classic contact fit. Requires numpy, scipy, clarabel and a C++ compiler.

From game/, run python tools/legacy_contacts.py in a C++ compiler shell.
Supply one or more motion names to update only those tracks. Use --check
to sample the published, quantized tracks at quarter-key intervals.
For small cloth edits use --refit with the existing tracks and verify with
--check. The Vite build needs only the JSON cache, never Python or the solver.
"""

import argparse
import ctypes as ct
import json
import os
import subprocess
from pathlib import Path

import clarabel
import numpy as np
from scipy import sparse
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "tmp/legacy-contacts"
BUILD.mkdir(exist_ok=True, parents=True)
TRACKS = ROOT / "tools/legacy_contacts.json"
PALETTE = 72
MAX_BONES = PALETTE * 2
CONTROLS = [0, 2, 53, 6, 30, 55, 60, 56, 61]
N = len(CONTROLS)
D = 2 * N * 3
VERTEX = np.dtype([("p", "f4", 3), ("pad", "u1", 16), ("j", "u2", 4), ("w", "f4", 4)])
HIT = np.dtype(
    [
        ("f", "i4"),
        ("pair", "i4"),
        ("a", "i4"),
        ("b", "i4"),
        ("n", "f4", 3),
        ("gap", "f4"),
    ]
)


def library():
    src = ROOT / "unreal/ArmbarWeb/Tools/hair_planes.cpp"
    dst = BUILD / ("classic.dll" if os.name == "nt" else "classic.so")
    if not dst.exists() or dst.stat().st_mtime < src.stat().st_mtime:
        stride = f"JQ_CONTACT_STRIDE={MAX_BONES * 2}"
        if os.name == "nt":
            cmd = [
                "cl",
                "/nologo",
                "/LD",
                "/O2",
                "/fp:fast",
                "/arch:AVX2",
                "/EHsc",
                "/DJQ_CONTACT_Y_UP",
                "/D" + stride,
                str(src),
                "/Fe:" + str(dst),
            ]
        else:
            cmd = [
                "c++",
                "-O3",
                "-shared",
                "-std=c++17",
                "-fPIC",
                "-DJQ_CONTACT_Y_UP",
                "-D" + stride,
                str(src),
                "-o",
                str(dst),
            ]
        subprocess.run(cmd, cwd=BUILD, check=True)
    fn = ct.CDLL(str(dst)).planes
    fn.argtypes = [
        ct.c_int if i in [0, 3, 5, 8, 11, 13] else ct.c_void_p for i in range(15)
    ]
    fn.restype = ct.c_int
    return fn


native = library()
# Check fast sweeps between the authored keys inside the optimization as well.
extra = {
    "triangle_choke": list(range(21, 50)),
    "double_leg": list(range(68, 105)),
    "trap_roll_escape": [*range(85, 108), *range(135, 149)],
    "armbar": list(range(7, 15)),
    "single_leg": list(range(30, 45)),
}


def fitted(name, check, keys=None):
    if keys is not None:
        (BUILD / (name + ".glb.keys")).write_text(json.dumps(keys))
    path = BUILD / (name + ".glb")
    code = """
import {readFileSync, writeFileSync} from 'node:fs';
import {fitLegacyGarments} from './tools/vite_animation_cast.mjs';
import {fitLegacyContacts} from './tools/legacy_contacts.mjs';
import {unpackGlb} from './tools/animation_cast_models.mjs';
const [name,file,mode]=process.argv.slice(1);
const ref=unpackGlb(readFileSync('public/assets/orbit/straight-arm-lock-opening.glb'));
const model=fitLegacyGarments(readFileSync('public/animations/bjj/'+name),ref,name);
const keys=mode==='provisional'?JSON.parse(readFileSync(file+'.keys','utf8')):undefined;
writeFileSync(file,(mode==='bake'?model:fitLegacyContacts(model,name,keys,{fitSkin:mode!=='planted'})).bytes);
"""
    subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            code,
            path.name,
            str(path),
            "provisional"
            if keys is not None
            else ("planted" if check == "planted" else "check" if check else "bake"),
        ],
        cwd=ROOT,
        check=True,
    )
    return path


def sample(path, check):
    code = """
import {readFileSync} from 'node:fs';
import {readPairedPose} from './tools/readPairedPose.mjs';
import {writeFileSync} from 'node:fs';
import {prepareCast,unpackGlb} from './tools/animation_cast_models.mjs';
const bytes=readFileSync(process.argv[1]), pose=readPairedPose(bytes);
const {template,collar}=prepareCast(unpackGlb(bytes),'',null,false,['lead','other']);
writeFileSync(process.argv[1]+'.bind',Buffer.concat(template.skins.map(skin=>{
  const a=template.accessors[skin.inverseBindMatrices], v=template.bufferViews[a.bufferView];
  return collar.subarray(v.byteOffset,v.byteOffset+v.byteLength);
})));
const extra=new Set(JSON.parse(process.argv[2]));
const times=process.argv[3]==='check'?pose.subframeTimes:pose.subframeTimes.filter((t,i)=>i%4===0||extra.has(Math.floor(i/4)));
const values=times.flatMap(t=>{
  const frame=pose.sample(t);
  return pose.gltf.skins.flatMap(skin=>skin.joints.flatMap(id=>frame[id].elements));
});
process.stdout.write(Buffer.from(Float32Array.from(values).buffer));
"""
    out = subprocess.check_output(
        [
            "node",
            "--input-type=module",
            "-e",
            code,
            str(path),
            json.dumps(extra.get(path.stem, [])),
            "check" if check else "bake",
        ],
        cwd=ROOT,
    )
    return np.frombuffer(out, dtype="f4").reshape(-1, 4, 4).transpose(0, 2, 1)


class Model:
    def __init__(self, path):
        self.bytes = path.read_bytes()
        n = int.from_bytes(self.bytes[12:16], "little")
        self.doc = json.loads(self.bytes[20 : 20 + n])
        self.offset = n + 28

    def data(self, index):
        a = self.doc["accessors"][index]
        v = self.doc["bufferViews"][a["bufferView"]]
        assert "byteStride" not in v
        offset = self.offset + v.get("byteOffset", 0) + a.get("byteOffset", 0)
        size = {"VEC3": 3, "VEC4": 4, "MAT4": 16, "SCALAR": 1}[a["type"]]
        dt = {5121: "u1", 5123: "u2", 5125: "u4", 5126: "f4"}[a["componentType"]]
        return np.frombuffer(
            self.bytes, dt, count=a["count"] * size, offset=offset
        ).reshape(-1, size)

    def pieces(self, prefix):
        for item in self.doc["nodes"]:
            if "mesh" not in item or not item["name"].startswith(prefix):
                continue
            part = self.doc["meshes"][item["mesh"]]["primitives"][0]
            a = part["attributes"]
            v = np.zeros(self.doc["accessors"][a["POSITION"]]["count"], VERTEX)
            v["p"] = self.data(a["POSITION"])
            v["w"] = self.data(a["WEIGHTS_0"])
            v["j"] = self.data(a["JOINTS_0"])
            yield (
                item["name"][len(prefix) :],
                v,
                self.data(part["indices"]).reshape(-1, 3),
            )


reference = {
    n: v["p"]
    for n, v, t in Model(
        ROOT / "public/assets/orbit/straight-arm-lock-opening.glb"
    ).pieces("Upper")
}


def cells(model, prefix):
    # Use one common bind pose for segmentation. Keep every triangle's
    # three vertices in the same convex hull, including at region seams.
    groups = {}
    for key, v, t in model.pieces(prefix):
        if key in ("Body", "GiJacket", "GiPantsMesh"):
            x, y, _z = reference[key][t].mean(axis=1).T
            side = (x < 0) * 100
            if key == "Body":
                idx = np.where(
                    y < 0.5,
                    side + 20 + (y > 0.075),
                    np.where(
                        abs(x) > 0.40, side + 10 + (abs(x) > 0.745), (y > 1.49) * 1
                    ),
                )
            elif key == "GiJacket":
                idx = np.where(
                    (abs(x) > 0.195) & (y > 1.19),
                    side + 30 + np.floor(abs(x) * 11),
                    np.floor(y * 11),
                )
            else:
                idx = np.where(y < 0.88, side + np.floor(y * 9), 10 + np.floor(y * 9))
        else:
            if key.startswith("Hair"):
                key = "Hair"
            if key.startswith("Belt"):
                key = "Belt"
            idx = np.zeros(len(t))
        for k in np.unique(idx):
            groups.setdefault(key + str(int(k)), []).append(v[np.unique(t[idx == k])])
    for key, parts in groups.items():
        v = np.concatenate(parts)
        yield key, v[np.unique(v["p"], axis=0, return_index=True)[1]]


def axes(n):
    t = (np.arange(n) + 0.5) * (np.pi * (3 - np.sqrt(5)))
    z = (np.arange(n) + 0.5) / n
    r = np.sqrt(1 - z * z)
    half = np.vstack([np.column_stack([np.cos(t) * r, np.sin(t) * r, z]), np.eye(3)])
    return np.ascontiguousarray(np.vstack([half, -half]).T, "f4")


def fitted_palette(actor, alternate):
    # The fixed scale child inserted at each wrist in prepareCast moves
    # the palm and all fingers about that wrist, after the animated TRS.
    fit = actor.copy()
    for start in (8, 32):
        hand = fit[:, start : start + 21]
        hand[:, :, :3, :3] *= 0.92
        hand[:, :, :3, 3] = (
            0.92 * hand[:, :, :3, 3] + 0.08 * actor[:, start : start + 1, :3, 3]
        )
    return (fit @ alternate)[:, :, :3]


class Scene:
    def __init__(self, path, check=False):
        m = Model(path)
        self.name = path.stem
        skins = m.doc["skins"]
        count = sum(len(s["joints"]) for s in skins)
        world = sample(path, check).reshape(-1, count, 4, 4)
        alt = (
            np.fromfile(str(path) + ".bind", dtype="f4")
            .reshape(-1, 4, 4)
            .transpose(0, 2, 1)
        )
        F = self.F = len(world)
        self.time = []
        for key in range(F):
            self.time.append(float(key))
            if (check or key in extra.get(path.stem, [])) and len(self.time) < F:
                self.time.extend([key + 0.25, key + 0.5, key + 0.75])
            if len(self.time) == F:
                break
        assert len(self.time) == F
        self.time = np.array(self.time)
        self.count_keys = 1 + int(self.time[-1])
        self.base = np.zeros((F, 2, MAX_BONES, 3, 4), "f4")
        self.centers = np.zeros((F, 2, N, 3))
        self.affects = np.zeros((2, N, MAX_BONES), bool)
        parents = {
            c: i for i, n in enumerate(m.doc["nodes"]) for c in n.get("children", [])
        }
        self.labels = []
        parts = []
        offset = 0
        for a, skin in enumerate(skins):
            ids = skin["joints"]
            n = len(ids)
            if n > PALETTE:
                raise ValueError("Increase Classic palette stride")
            actor = world[:, offset : offset + n]
            offset += n
            ib = (
                m.data(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
            )
            self.base[:, a, :n] = (actor @ ib)[:, :, :3]
            self.base[:, a, PALETTE : PALETTE + n] = fitted_palette(
                actor, alt[offset - n : offset]
            )
            self.centers[:, a] = actor[:, CONTROLS][:, :, :3, 3]
            for j, id in enumerate(ids):
                while id is not None:
                    if id in ids and ids.index(id) in CONTROLS:
                        self.affects[a, CONTROLS.index(ids.index(id)), j] = True
                    id = parents.get(id)
            self.affects[a, :, PALETTE:] = self.affects[a, :, :PALETTE]
            for key, v in cells(m, ["JQ_Attacker_", "JQ_Defender_"][a]):
                assert v["j"].max() < n, "Unexpected joint index"
                # Every support plane must clear both body types in each
                # role. Only duplicate vertices with affected influences.
                changed = np.isin(
                    v["j"], [1, 2, 3, 55, 60, *range(8, 29), *range(32, 53)]
                )
                extra_vertices = (
                    v[np.any(changed & (v["w"] > 0), axis=1)].copy()
                    if check
                    else v[:0].copy()
                )
                extra_vertices["j"] += PALETTE
                v = np.concatenate([v, extra_vertices])
                v["j"] += a * MAX_BONES
                parts.append(v)
                self.labels.append(key)
        self.v = np.concatenate(parts)
        self.offsets = np.cumsum([0] + list(map(len, parts)), dtype="i4")
        self.count = len(parts) // 2
        assert self.labels[: self.count] == self.labels[self.count :]
        pairs = [
            (i, j) for i in range(self.count) for j in range(self.count, 2 * self.count)
        ]
        # Check each foot and shin against the opposite leg of the same
        # athlete. Stop below the thigh to exclude the shared seat seam.
        legs = []
        for side in (0, 100):
            cells_on_leg = [f"Body{side + k}" for k in (20, 21)] + [
                f"GiPantsMesh{side + k}" for k in range(1, 6)
            ]
            legs.append([self.labels.index(key) for key in cells_on_leg])
        for actor in (0, self.count):
            pairs.extend((actor + i, actor + j) for i in legs[0] for j in legs[1])
        self.pairs = np.array(pairs + [(i, -1) for i in range(2 * self.count)], "i4")
        self.axes = axes(48)
        self.margin = np.full(len(self.pairs), 0.012, "f4")
        self.margin[len(pairs) :] = 2
        self.hits = np.empty(1200 * F, HIT)
        h = self.contacts(self.base)
        self.floor = np.zeros((F, 2 * self.count))
        only = h[h["b"] < 0]
        self.floor[only["f"], self.pairs[only["pair"], 0]] = only["gap"]
        self.margin[len(pairs) :] = 0.014

    def contacts(self, m, hint=None):
        m = np.ascontiguousarray(m, "f4")
        n = native(
            len(m),
            m.ctypes.data,
            self.v.ctypes.data,
            2 * self.count,
            self.offsets.ctypes.data,
            len(self.pairs),
            self.pairs.ctypes.data,
            self.margin.ctypes.data,
            self.axes.shape[1],
            self.axes.ctypes.data,
            hint.ctypes.data if hint is not None else None,
            4,
            self.hits.ctypes.data,
            len(self.hits),
            0,
        )
        if n < 0:
            raise ValueError("Too many contacts")
        return self.hits[:n].copy()

    def interpolate(self, d):
        i = self.time.astype(int)
        w = (self.time - i)[:, None, None, None]
        return d[i] + (d[np.minimum(i + 1, len(d) - 1)] - d[i]) * w

    def pose(self, d):
        # Each transform is expressed about its original world pivot.
        # Ancestors act last, matching hierarchically composed local TRS.
        m = self.base.copy()
        self.origins = np.zeros_like(self.centers)
        self.frames = np.empty((*self.centers.shape, 3))
        rotations = {}
        for c in range(1, N):
            r = (
                Rotation.from_rotvec(d[:, :, c].reshape(-1, 3))
                .as_matrix()
                .reshape(-1, 2, 3, 3)
            )
            ancestor = next(
                (p for p in reversed(range(1, c)) if self.affects[0, p, CONTROLS[c]]), 0
            )
            basis, t = rotations.get(
                ancestor, (np.broadcast_to(np.eye(3), r.shape), d[:, :, 0])
            )
            self.origins[:, :, c] = t + np.einsum(
                "faij,faj->fai", basis, self.centers[:, :, c]
            )
            self.frames[:, :, c] = basis @ Rotation.from_rotvec(
                0.5 * d[:, :, c].reshape(-1, 3)
            ).as_matrix().reshape(-1, 2, 3, 3)
            rotations[c] = (
                basis @ r,
                self.origins[:, :, c]
                - np.einsum("faij,faj->fai", basis @ r, self.centers[:, :, c]),
            )
        for c in reversed(range(1, N)):
            pivot = self.centers[:, :, c]
            R = (
                Rotation.from_rotvec(d[:, :, c].reshape(-1, 3))
                .as_matrix()
                .reshape(-1, 2, 3, 3)
            )
            t = pivot - np.einsum("faij,faj->fai", R, pivot)
            for a in [0, 1]:
                use = self.affects[a, c]
                block = R[:, a, None] @ m[:, a, use]
                block[:, :, :, 3] += t[:, a, None]
                m[:, a, use] = block
        m[:, :, :, :, 3] += d[:, :, 0, None, :]
        return m

    def jac(self, m, h):
        # Derivative of support along each separating normal. Accumulate
        # weighted lever arms only for descendants of the active pivot.
        J = np.zeros((len(h), 2, N, 3))
        f = h["f"]
        # Two legs of the same actor share a root. Accumulate both sides
        # so their signed root derivatives cancel for a self contact.
        for a, key, sign in [(0, "a", 1), (1, "b", -1), (1, "a", 1), (0, "b", -1)]:
            sel = np.flatnonzero(
                (h[key] >= 0) & (self.v["j"][h[key], 0] // MAX_BONES == a)
            )
            v = self.v[h[key][sel]]
            bones = v["j"] % MAX_BONES
            normal = h["n"][sel] * sign
            idx = f[sel]
            J[sel, a, 0] += normal
            pts = m[idx[:, None], a, bones]
            pts = (pts[:, :, :, :3] @ v["p"][:, None, :, None])[:, :, :, 0] + pts[
                :, :, :, 3
            ]
            for c in range(1, N):
                mass = self.affects[a, c, bones] * v["w"]
                origin = self.origins[idx, a, c]
                arm = np.einsum("hk,hki->hi", mass, pts - origin[:, None])
                J[sel, a, c] += np.einsum(
                    "hi,hij->hj", np.cross(arm, normal), self.frames[idx, a, c]
                )
        return J.reshape(len(h), D)


def starting_pose(scene, d):
    # Pick the same side of a trapped contact throughout each take.
    f = np.arange(scene.count_keys)
    name = scene.name
    if name == "triangle_choke":
        # Rise over the near shoulder with the trailing shin on the outside.
        d[:, 0, 0] = [0, -0.035, -0.09]
        d[:, 1, 0] = [0, 0.035, 0.09]
        d[:, 0, 5, 2] = -0.50
        d[:, 0, 6, 2] = 0.42
        d[:, 0, 7] = [-0.15, -0.15, -0.79]
        d[:, 0, 8, 2] = 0.67
        d[:, 1, 4, 2] = -0.32
    if name == "double_leg":
        d[:, 0, 0, 2] = np.interp(f, [28, 50, 78, 92, 100], [0, 0.075, 0.095, 0.02, 0])
        d[:, 1, 0, 2] = -d[:, 0, 0, 2]
        d[:, 0, 0, 1] = np.interp(f, [67, 83, 95], [0, 0.125, 0.065])
        d[:, 1, 3, 2] = np.interp(
            f, [20, 40, 70, 90, 125], [0, -0.40, -0.4, 0.45, 0.45]
        )
        d[:, 1, 4, 2] = -d[:, 1, 3, 2]
        # Land between the knees, with the feet closing behind the belt.
        w = np.clip((f - 67) / 19, 0, 1)
        d[:, 0, 5:7, 0] = -0.65 * w[:, None]
        d[:, 0, 5, 2] = 0.33 * w
        d[:, 0, 6, 2] = -0.33 * w
        d[:, 1, 5, 2] = -0.34 * w
        d[:, 1, 6, 2] = 0.34 * w
        d[:, 1, 7:9, 0] = 0.89 * w[:, None]
    if name == "trap_roll_escape":
        angle = np.clip((f - 74) / 43, 0, 1) * np.pi
        d[:, 0, 0, 0] = 0.16 * np.sin(angle)
        d[:, 1, 0, 0] = -0.16 * np.sin(angle)
        d[:, 0, 0, 1] = np.maximum(0, -0.22 * np.cos(angle))
        d[:, 1, 0, 1] = np.maximum(0, 0.22 * np.cos(angle))
        d[:, 0, 0, 2] = 0.09
        d[:, 1, 0, 2] = -0.09
        d[:, :, 5:7, 0] = (0.52 * np.cos(angle))[:, None, None]
        d[:, :, 5:7, 1] = (0.52 * np.sin(angle))[:, None, None]
        d[:, 1, 3, 2] = -0.38
        d[:, 1, 4, 2] = 0.38
    if name == "armbar":
        # The right foot passes along the chest below the left shin.
        d[:, 0, 5, 1] = 0.18
        d[:, 0, 6, 1] = -0.25
        d[:, 0, 8, 1] = -0.12
        d[:, 0, 5, 2] = -0.22
        d[:, 0, 6, 2] = -0.35
        d[:, 0, 0, 1] = 0.045
        d[:, 0, 0, 0] = 0.04


def solve(scene, previous=None):
    f = scene.count_keys
    eye = sparse.eye(f, format="csr")
    v = eye[1:] - eye[:-1]
    a = v[1:] - v[:-1]
    # Penalize deviation, velocity and acceleration of the correction.
    fast = scene.name in extra
    speed, accel = (26.0, 260.0) if fast else (14.0, 120.0)
    cost = sparse.kron(
        eye + speed * (v.T @ v) + accel * (a.T @ a),
        sparse.diags(
            np.tile(
                np.repeat([1.0, 0.65, 0.24, 0.16, 0.16, 0.31, 0.31, 0.16, 0.16], 3), 2
            )
        ),
        format="csc",
    )
    if scene.name == "double_leg":
        costs = np.ones((f, 2, N, 3))
        costs[:, :, 0, 1] = 2.65
        mult = sparse.diags(costs.ravel())
        cost = mult @ cost @ mult
    st = clarabel.DefaultSettings()
    st.verbose = False
    st.direct_solve_method = "qdldl"
    st.max_threads = 1
    st.tol_gap_abs = st.tol_gap_rel = st.tol_feas = 1e-5
    # A cloth refit should stay on the existing side of a close contact.
    # Start at the published solution and damp movement away from it.
    d = np.zeros((f, 2, N, 3))
    if previous is None:
        starting_pose(scene, d)
    elif previous:
        d[:] = np.asarray(previous).reshape(d.shape) * 0.0001
    goal = d.copy() if previous is not None else np.zeros_like(d)
    minimum = 20 if fast else 21
    if previous is not None or not np.any(d):
        minimum = 0
    for step in range(42):
        m = scene.pose(scene.interpolate(d))
        h = scene.contacts(m)
        mat = h["b"] < 0
        floor = scene.floor[h["f"], scene.pairs[h["pair"], 0]]
        target = np.where(mat, np.minimum(-0.008, floor - 0.001), 0.005)
        err = target - h["gap"]
        active = ~mat
        worst = err[active].max(initial=0)
        if worst < 0.0015 and step >= minimum:
            break
        # Couple subframe contacts to their two bracketing keyframes.
        use = err > -0.018
        h = h[use]
        err = err[use]
        j = scene.jac(m, h)
        ii, jj = np.nonzero(j)
        t = scene.time[h["f"][ii]]
        i = t.astype(int)
        w = t - i
        use = w > 0
        values = j[ii, jj]
        J = sparse.csc_matrix(
            (
                np.r_[values * (1 - w), values[use] * w[use]],
                (np.r_[ii, ii[use]], np.r_[jj + D * i, (jj + D * i + D)[use]]),
            ),
            shape=(len(h), d.size),
        )
        # Slack is cheap at the first deeply embedded pose. Increase
        # pressure gradually while damping the return to the source pose.
        pressure = min(8000, 14.0 * 1.32**step)
        relax = (
            max(0, min(0.22, (27 - step) * 0.028))
            if fast
            else max(0, min(0.26, (22 - step) * 0.028))
        )
        P = sparse.block_diag([cost, sparse.eye(len(h)) * pressure])
        A = sparse.hstack([-J, -sparse.eye(len(h))], format="csc")
        c = np.r_[relax * (cost @ (d - goal).ravel()), np.zeros(len(h))]
        r = clarabel.DefaultSolver(
            sparse.triu(P, format="csc"),
            c,
            A,
            -err,
            [clarabel.NonnegativeConeT(len(h))],
            st,
        ).solve()
        if r.status not in (
            clarabel.SolverStatus.Solved,
            clarabel.SolverStatus.AlmostSolved,
        ):
            raise ValueError(r.status)
        u = np.array(r.x[: d.size]).reshape(d.shape)
        lim = (
            np.linalg.norm(u, axis=-1)
            / np.array([0.04, 0.08, 0.15, 0.14, 0.14, 0.1, 0.1, 0.14, 0.14])[None, None]
        )
        d += u / np.maximum(1, lim.max(axis=(1, 2)))[:, None, None, None]
    else:
        raise ValueError(f"{scene.name}: contact solver did not converge")
    if previous is None and scene.name == "double_leg":
        # A grazing hair/sleeve contact occurs halfway through the entry.
        d[:, 0, 0, 0] += 0.0016 * np.interp(
            np.arange(len(d)), [48, 51, 60, 62], [0, 1, 1, 0]
        )
    if not np.isfinite(d).all():
        raise ValueError(scene.name)
    q = np.rint(d.reshape(len(d), D) * 10000).astype(int)
    return q.tolist() if q.any() else []


def fit_variants(scene, keys):
    # Keep the approved motion. The extra width may graze the belt or
    # trousers. Let the roots move by millimetres and the legs pivot by
    # fractions of a degree when opposite shins press on the same belt.
    m = scene.pose(np.zeros((scene.F, 2, N, 3)))
    h = scene.contacts(m)
    h = h[(h["b"] >= 0) & (h["gap"] < 0.006)]
    if not len(h) or h["gap"].min() > 0:
        return keys
    f = scene.count_keys
    eye = sparse.eye(f, format="csr")
    v = eye[1:] - eye[:-1]
    a = v[1:] - v[:-1]
    joint = (
        scene.jac(m, h).reshape(len(h), 2, N, 3)[:, :, [0, 5, 6]].reshape(len(h), 18)
    )
    cost = sparse.kron(
        eye + 16 * (v.T @ v) + 180 * (a.T @ a),
        sparse.diags([1.0, 3.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0] * 2),
        format="csc",
    )
    # Apply the contact to both bracketing keys so that interpolated
    # frames clear the same support plane.
    ii, jj = np.nonzero(joint)
    clock = scene.time[h["f"][ii]]
    frame = clock.astype(int)
    w = clock - frame
    use = w > 0
    values = joint[ii, jj]
    col = jj + 18 * frame
    con = sparse.csc_matrix(
        (
            np.r_[values * (1 - w), values[use] * w[use]],
            (np.r_[ii, ii[use]], np.r_[col, col[use] + 18]),
        ),
        shape=(len(h), f * 18),
    )
    st = clarabel.DefaultSettings()
    st.verbose = False
    st.max_threads = 1
    st.direct_solve_method = "qdldl"
    st.tol_gap_abs = st.tol_gap_rel = st.tol_feas = 1e-7
    r = clarabel.DefaultSolver(
        sparse.triu(cost, format="csc"),
        np.zeros(18 * f),
        -con,
        1000.0 * h["gap"] - 0.65,
        [clarabel.NonnegativeConeT(len(h))],
        st,
    ).solve()
    if r.status not in (
        clarabel.SolverStatus.Solved,
        clarabel.SolverStatus.AlmostSolved,
    ):
        raise ValueError(r.status)
    delta = np.asarray(r.x).reshape(f, 2, 3, 3) * 0.001
    print(
        scene.name,
        "peak shift",
        np.linalg.norm(delta, axis=-1).max((0, 1)) * 1000,
        "mm / mrad",
        flush=True,
    )
    if np.linalg.norm(delta, axis=-1).max() > 0.004:
        raise ValueError(scene.name + ": variant requires new joint fit")
    out = (
        np.array(keys).reshape(f, 2, N, 3) * 0.0001 if keys else np.zeros((f, 2, N, 3))
    )
    out[:, :, 0] += delta[:, :, 0]
    for i, bone in [(1, 5), (2, 6)]:
        change = Rotation.from_rotvec(delta[:, :, i].reshape(-1, 3))
        previous = Rotation.from_rotvec(out[:, :, bone].reshape(-1, 3))
        out[:, :, bone] = (change * previous).as_rotvec().reshape(f, 2, 3)
    return np.rint(out.reshape(f, D) * 10000).astype(int).tolist()


def check_held_grip(scene):
    """Keep the authored hold and require separation on both moving leg chains."""
    original = Scene(fitted(scene.name, False), True)
    legs = np.zeros(MAX_BONES, bool)
    legs[55:65] = legs[PALETTE + 55 : PALETTE + 65] = True
    # Includes the actual hands, helper joints and both alternate fits.
    if not np.array_equal(scene.base[:, :, ~legs], original.base[:, :, ~legs]):
        raise ValueError("Contact fit moved the held grip")

    # Gripping surfaces touch in the source. Compare every opposing pair
    # at its own time. No new or deeper contact is allowed, and the planted
    # legs must clear the other athlete and the mat even at the original
    # contact points.
    baseline = original.contacts(original.base)
    limits = np.zeros((scene.F, len(scene.pairs)), dtype="f4")
    limits[baseline["f"], baseline["pair"]] = np.minimum(0, baseline["gap"])
    moving = legs[scene.v["j"] % MAX_BONES] & (scene.v["w"] > 0)
    regions = np.logical_or.reduceat(moving.any(axis=1), scene.offsets[:-1])
    regions = np.append(regions, False)  # -1 denotes the mat
    limits[:, regions[scene.pairs].any(axis=1)] = 0
    h = scene.contacts(scene.base)
    below = h["gap"] < limits[h["f"], h["pair"]] - 1e-6
    if np.any(below):
        row = h[below][0]
        a, b = scene.pairs[row["pair"]]
        raise ValueError(
            f"New contact at frame {row['f'] / 4}: {scene.labels[a]} / "
            f"{scene.labels[b] if b >= 0 else 'mat'}"
        )
    print(scene.name, scene.F, "poses, grip held, no additional contact", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--refit", action="store_true")
    parser.add_argument("names", nargs="*")
    args = parser.parse_args()
    moves = sorted(
        json.loads((ROOT / "public/animations/bjj/manifest.json").read_text())[
            "animations"
        ]
    )
    tracks = json.loads(TRACKS.read_text()) if TRACKS.exists() else {}
    for name in args.names or moves:
        if name not in moves:
            parser.error("Unknown move: " + name)
        if name == "rear_naked_choke":
            # Its single calibrated thigh/calf pose holds both pairs of feet
            # stationary. A free root/shoulder solve pulls the grip apart.
            check_held_grip(Scene(fitted(name, "planted"), True))
            # Sample the final skin as well as the unchanged grip rig. Allow
            # no carryover of the original upper-body intersections.
            skin = Scene(fitted(name, True), True)
            h = skin.contacts(skin.base)
            if np.any((h["b"] >= 0) & (h["gap"] <= 0)):
                raise ValueError("Opponent contact in the fitted rear choke")
            print(name, skin.F, "clear poses", flush=True)
            continue
        scene = Scene(fitted(name, args.check), args.check or args.refit)
        if args.check:
            h = scene.contacts(scene.base)
            colliding = h[(h["b"] >= 0) & (h["gap"] <= 0)]
            if len(colliding):
                row = colliding[np.argmin(colliding["gap"])]
                raise ValueError(f"{name}: no separating plane at frame {row['f'] / 4}")
            print(name, scene.F, "clear poses", flush=True)
        else:
            keys = solve(scene, tracks[name + ".glb"] if args.refit else None)
            variants = Scene(fitted(name, True, keys), True)
            tracks[name + ".glb"] = fit_variants(variants, keys)
            print(name, scene.count_keys, "keys", flush=True)
    if not args.check:
        content = (
            "{\n"
            + ",\n".join(
                f'  "{name}.glb": ['
                + ",\n    ".join(
                    json.dumps(row, separators=(",", ":"))
                    for row in tracks[name + ".glb"]
                )
                + "]"
                for name in moves
            )
            + "\n}\n"
        )
        TRACKS.write_text(content, encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()

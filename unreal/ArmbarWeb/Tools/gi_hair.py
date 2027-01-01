"""Bake paired contact correction into the existing 134 joint study palette.

The geometry pass operates in bind centimetres. Separate the two athletes
against a shared envelope for every fitted hairstyle. Resolve arm, grip and
neck contacts together, then let the outer strands rebound independently
along the free directions. Playback uses ordinary linear blend skinning.
"""

import ctypes as ct
import os
import subprocess

import clarabel
import numpy as np
from gi_contact import ARMS, LEGS, directions, unit
from pack_armbar import ROOT, VERTEX
from render_storage import prepare_output
from scipy import sparse
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter1d, maximum_filter1d
from scipy.sparse.csgraph import connected_components
from scipy.spatial import ConvexHull

CENTER = np.array([0.0, -33.2, 164.2])
RADII = np.array([9.55, 11.3, 12.45])
HAIR = 27
N = 28
D = N * 2
AXES = directions(56)
HIT = np.dtype([("f", "i4"), ("pair", "i4"), ("a", "i4"), ("b", "i4"), ("n", "f4", 3), ("gap", "f4")])


def weight_hair(name, v):
    # The base mesh wraps the shared scalp. Only the loose sections
    # outside that surface can move under pressure.
    if np.any(v["joints"][v["weights"] > 0] != 54):
        raise ValueError(f"{name}: expected rigid scalp weights before fitting")
    v = v.copy()
    p = v["position"]
    radius = np.linalg.norm((p - CENTER) / RADII, axis=1)
    radius = np.maximum(radius, (CENTER[2] - p[:, 2]) / 6.3)
    w = np.clip((1 - 1 / np.maximum(1, radius)) / 0.85, 0, 1)
    w[
        : 3841 if name in ("hair-360-waves", "hair-skin-fade", "hair-coil-buzz", "hair-coily-fade") else 785
    ] = 0
    v["joints"][:, :2] = [54, 0]
    v["weights"][:, 0] = 1 - w
    v["weights"][:, 1] = w
    return v


def mesh(folder, name):
    raw = (folder / (name + ".part")).read_bytes()
    n = int.from_bytes(raw[:4], "little")
    v = np.frombuffer(raw, VERTEX, count=n, offset=8)
    t = np.frombuffer(raw, "<u4", offset=8 + VERTEX.itemsize * n).reshape(-1, 3)
    return v, t


def unique(v):
    return v[np.unique(v["position"], axis=0, return_index=True)[1]]


def samples(v, n=700, hair=False):
    v = unique(v)
    pts = v["position"]
    if len(v) < n // 2:
        return v
    axes = directions(n)
    idx = []
    for level in [0.0, 0.6, 0.85, 0.95, 1.0] if hair else [0.0]:
        p = pts - CENTER
        if hair:
            p = p * (1 - 0.85 * level * v["weights"][:, 1, None])
        if np.linalg.matrix_rank(p - p.mean(0)) < 3:
            return v
        ids = ConvexHull(p).vertices
        if len(ids) < n // 2:
            idx.append(ids)
            continue
        for a in range(0, len(axes), 256):
            idx.append(ids[(p[ids] @ axes[a : a + 256].T).argmax(0)])
    return v[np.unique(np.concatenate(idx))]


def pieces(folder, body=None):
    g = {}

    def add(name, v, t, mask, groups=None):
        cells = g.setdefault(name, [])
        if groups is None:
            groups = np.zeros(len(t))
        for i in np.unique(groups[mask]):
            ids = np.unique(t[mask & (groups == i)])
            cells.append(unique(v[ids]))

    v, t = mesh(folder, "body")
    if body is not None:
        # Sample the same contact skin as the grip solver, before the cuff pass.
        v = body
    x, y, z = v["position"][t].mean(1).T
    for k, sign in enumerate((1, -1)):
        section = np.searchsorted([64, 70, 75, 80, 84, 88], sign * x)
        section[(section >= 2) & (y > -35.5) & (z < 140)] = 7
        add("p" + str(k), v, t, sign * x > 50, section)
        add("body", v, t, (sign * x > 0) & (z < 50), ((y + 50) // 10) + (z > 8) * 5)
    add("body", v, t, (abs(x) <= 50) & (z >= 50), z // 8)
    v, t = mesh(folder, "jacket")
    x, y, z = v["position"][t].mean(1).T
    _, index = np.unique(np.rint(v["position"] * 1000), axis=0, return_inverse=True)
    edges = index.ravel()[t]
    graph = sparse.coo_matrix((np.ones(edges.size), (edges.ravel(), np.roll(edges, 1, axis=1).ravel())))
    _, labels = connected_components(graph, directed=False)
    groups = labels[edges[:, 0]]
    torso = np.ones(len(t), bool)
    for k, sign in enumerate((1, -1)):
        part = np.isin(groups, np.unique(groups[sign * x > 50]))
        add("s" + str(k), v, t, part, np.searchsorted([12, 19, 27, 34, 41, 47, 53, 59], x * sign))
        torso &= ~part
    add("coat", v, t, torso, z // 6)
    v, t = mesh(folder, "pants")
    x, y, z = v["position"][t].mean(1).T
    add("leg", v, t, z > -100, z // 8 + (x < 0) * 30)
    v, t = mesh(folder, "belt")
    x, y, z = v["position"][t].mean(1).T
    add("coat", v, t, z > -100, (z < 98) * 2 + (y > -20))
    for prefix in ["stripe", "patch", "face", "hair"]:
        items = []
        for file in sorted(folder.glob(prefix + "-*.part")):
            v, t = mesh(folder, file.stem)
            items.append(v[np.unique(t)])
        v = np.concatenate(items)
        if prefix == "face":
            extra = []
            for file in sorted(folder.glob("beard-*.part")):
                bv, bt = mesh(folder, file.stem)
                extra.append(bv[np.unique(bt)])
            v = np.concatenate([v, *extra])
        if prefix == "hair":
            g["hair"] = [samples(v, 1350, True)]
        elif prefix == "face":
            rigid = (v["weights"] * (v["joints"] == 54)).sum(1) > 0.999999
            g["face"] = [samples(v[rigid], 1250), unique(v[~rigid])]
        else:
            g["coat"].append(samples(v))
    return g


def blend(v, pivots):
    # Nine independent offsets for pelvis, chest, head and the three
    # pivots of each arm. Use the same linear weights as the packed mesh.
    w = np.zeros((len(v), 9))

    def mass(ids):
        return (np.isin(v["joints"], ids) * v["weights"]).sum(1)

    w[:, 2] = mass([54, 65, 66, 0])
    w[:, 1] = mass([4, 53]) + mass(3) * 0.68 + mass(2) * 0.33
    x = v["position"][:, 0].astype(float)
    extra = [j for chain in LEGS for j in chain[1:-1]]
    for k, chain in enumerate(ARMS):
        b = 3 + 3 * k
        a, e, c = pivots[k][:, 0]
        upper = mass(chain[0])
        fore = mass(chain[-1])
        w[:, b] = mass(chain[0] - 1) + upper * ((e - x) / (e - a))
        w[:, b + 1] = mass(chain[1:-1]) + upper * ((x - a) / (e - a)) + fore * ((c - x) / (c - e))
        w[:, b + 2] = mass(
            [i for i in range(chain[0] + 2, chain[0] + 23) if i not in extra + list(chain[1:-1])]
        ) + fore * ((x - e) / (c - e))
    w[:, 0] = 1 - w.sum(1)
    return w


def palette(src, d, sleeves):
    out = src.copy()
    for a in (0, 1):
        x = d[:, a, :27].reshape(-1, 9, 3)
        body = out[:, 65 * a : 65 * (a + 1)]
        anchors = [j for chain in LEGS for j in chain[1:-1]]
        body[:, :, :, 3][:, [1, *anchors, *range(55, 65)]] += x[:, 0, None]
        body[:, 2, :, 3] += 0.67 * x[:, 0] + 0.33 * x[:, 1]
        body[:, 3, :, 3] += 0.32 * x[:, 0] + 0.68 * x[:, 1]
        body[:, :, :, 3][:, [4, 53]] += x[:, 1, None]
        body[:, 54, :, 3] += x[:, 2]
        out[:, 130 + a * 2 : 132 + a * 2, :, 3] += x[:, 2, None]
        for k in range(2):
            sleeves[k].apply(body, x[:, 3 + 3 * k : 6 + 3 * k])
        skull = body[:, 54]
        scale = d[:, a, HAIR, None] / 14
        body[:, 0, :, :3] = skull[:, :, :3] * (1 - 0.85 * scale[:, None])
        body[:, 0, :, 3] = skull[:, :, 3] + 0.85 * scale * (skull[:, :, :3] @ CENTER)
    return out


def contact_library():
    # This helper is only needed by the offline study baker.
    source = (ROOT / "Tools" / "hair_planes.cpp").resolve()
    build = ROOT / "Local" / "hair"
    prepare_output(build, dedicated=True)
    windows = os.name == "nt"
    target = build / ("hair_planes.dll" if windows else "hair_planes.so")
    if not target.exists() or target.stat().st_mtime_ns < source.stat().st_mtime_ns:
        if windows:
            cmd = [
                "cl",
                "/nologo",
                "/LD",
                "/O2",
                "/fp:fast",
                "/arch:AVX2",
                "/EHsc",
                "/std:c++17",
                str(source),
                "/link",
                "/out:" + str(target),
            ]
        else:
            cmd = ["c++", "-O3", "-std=c++17", "-shared", "-fPIC", str(source), "-o", str(target)]
        subprocess.run(cmd, check=True, cwd=build)
    return ct.CDLL(str(target))


class Bounds:
    capacity = 280

    def __init__(self, folder, sleeves, body=None):
        self.sleeves = sleeves
        lib = contact_library()
        self.native = lib.planes
        self.native.argtypes = [
            ct.c_int,
            ct.c_void_p,
            ct.c_void_p,
            ct.c_int,
            ct.c_void_p,
            ct.c_int,
            ct.c_void_p,
            ct.c_void_p,
            ct.c_int,
            ct.c_void_p,
            ct.c_void_p,
            ct.c_int,
            ct.c_void_p,
            ct.c_int,
            ct.c_void_p,
        ]
        self.native.restype = ct.c_int
        self.lips = mesh(folder, "jacket")[0][[3443, 3756]]
        groups = pieces(folder, body)
        self.rows = [v for g in groups.values() for v in g]
        idx = {}
        self.count = len(self.rows)
        self.offsets = np.cumsum([0] + [len(v) for v in self.rows] * 2, dtype="i4")
        i = 0
        for key, blocks in groups.items():
            idx[key] = np.arange(i, i + len(blocks))
            i += len(blocks)
        self.idx = idx
        v = np.concatenate(self.rows)
        self.w = blend(v, [s.pivots for s in sleeves[:2]])
        self.flex = np.zeros((len(v), 3))
        sl = slice(self.offsets[idx["hair"][0]], self.offsets[idx["hair"][0] + 1])
        self.flex[sl] = -0.85 / 14 * v["weights"][sl, 1, None] * (v["position"][sl] - CENTER)
        self.v = np.concatenate([v, v])
        self.nv = len(v)
        for a in (0, 1):
            j = self.v["joints"][a * len(v) : (a + 1) * len(v)]
            j[:] = np.where(j < 65, j + a * 65, j + 65 + a * 2)
        if self.v["joints"].max() >= 134 or self.v.dtype.itemsize != 52 or HIT.itemsize != 32:
            raise ValueError("Unexpected contact vertex or joint layout")
        self.actions = []

        def pair(a, g, b, h, kind, margin=1.0):
            for i in idx[g] + self.count * a:
                for j in idx[h] + self.count * b if h else [-1]:
                    self.actions.append((i, j, kind, margin, a, b, g, h))

        for a in (0, 1):
            b = 1 - a
            for c in (a, b):
                for key in ["s0", "s1", "p0", "p1", "leg", "coat", "body"]:
                    pair(a, "hair", c, key, "hair")
                if c != a:
                    pair(a, "hair", c, "face", "hair")
            if a == 0:
                pair(a, "hair", b, "hair", "hair")
            pair(a, "hair", a, None, "hairfloor", -1.0)
            for k in (0, 1):
                hand = "p" + str(k)
                sleeve = "s" + str(k)
                for name in ["leg", "coat", "body", "face", "s0", "s1", "p0", "p1"]:
                    if name != sleeve and name != hand and (name != "p0" or k == 0):
                        pair(a, hand, a, name, "own")
                    if not name.startswith("p") or a == 0:
                        pair(a, hand, b, name, "grip", 1.5)
                if a == 0:
                    for other in ["s0", "s1"]:
                        pair(a, sleeve, b, other, "sleeve")
                pair(a, sleeve, a, None, "mat", -2.0)
                pair(a, hand, a, None, "floor", -2.0)
        self.pairs = np.ascontiguousarray([r[:2] for r in self.actions], dtype="i4")
        self.kinds = np.array([r[2] for r in self.actions])
        self.margins = np.array([r[3] for r in self.actions], "f")
        self.names = np.array([str(r[7]) for r in self.actions])
        self.actors = np.array([r[4:6] for r in self.actions])
        self.axes = np.ascontiguousarray(AXES.T, dtype=np.float32)

    def detect(self, m, hints=None, refine=3, deep=False):
        m = np.ascontiguousarray(m, dtype="f")
        if m.ndim != 4 or m.shape[1:] != (134, 3, 4) or not np.isfinite(m).all():
            raise ValueError("Expected a finite 134-joint paired take")
        out = np.empty(len(m) * self.capacity, HIT)
        dist = np.empty((len(out), len(AXES)), "f") if deep else None

        def ptr(x):
            if x is None:
                return 0
            if not x.flags.c_contiguous:
                raise ValueError("Noncontiguous input to contact solver")
            return x.ctypes.data

        n = self.native(
            len(m),
            ptr(m),
            ptr(self.v),
            2 * self.count,
            ptr(self.offsets),
            len(self.actions),
            ptr(self.pairs),
            ptr(self.margins),
            len(AXES),
            ptr(self.axes),
            ptr(hints),
            refine,
            ptr(out),
            len(out),
            ptr(dist),
        )
        if n < 0:
            raise ValueError("too many contacts")
        if deep:
            return out[:n], dist[:n]
        return out[:n]


def step_over(m):
    # Give the trapped head room under the leading leg. Lift the knee
    # through the step, then settle the calf over the front of the face.
    f = np.arange(len(m))
    knots = [0, 156, 169, 176, 185, 203, 229, len(f) - 1]
    d = PchipInterpolator(
        knots,
        [[0, 0, 0], [0, 0, 0], [0, -1, 4], [0, -2, 14], [0, -5, 14], [0, -6, 11.5], [0, -4, 11], [0, -4, 11]],
    )(f)
    lift = PchipInterpolator(knots, [0, 0, 0, 5, 4, 2, 0, 0])(f)
    k = 51.2368
    for slot, anchor in [(55, 94.0), (56, 5.64683)]:
        slope = (d - (lift[:, None] * np.array([0, 0, 1]) if slot == 56 else 0)) / (k - anchor)
        m[:, slot, :, 2] += slope
        m[:, slot, :, 3] += d - k * slope
    m[:, :, :, 3][:, [24, 28, 59]] += d[:, None]
    m[:, [57, 58], 2, 3] += lift[:, None]


def paths(b, m, hits, dist):
    # Select a common exit for a head trapped between several surfaces.
    # Samples are rays in the current world pose, tied together in time.
    hint = np.zeros((len(m), 2 * b.count, 3), "f")
    cos = AXES @ AXES.T
    for role in (0, 1):
        pid = hits["pair"]
        name = b.names[pid]
        a, c = b.actors[pid].T
        valid = (a == role) & (c != a) & (b.kinds[pid] == "hair")
        frames = hits["f"]
        depth = np.zeros((len(m), len(AXES)), "f")
        for extra, weight in [(["coat", "leg", "body", "hair", "face"], 1), (["s0", "s1"], 0.52)]:
            active = np.flatnonzero(valid & np.isin(name, extra) & (dist.max(1) < 0.1))
            for start in range(0, len(active), 128):
                j = active[start : start + 128]
                speed = (cos[None] / np.maximum(0.16 - dist[j, :, None], 0.01)).max(1)
                np.maximum.at(depth, frames[j], weight / speed)
        cost = np.minimum(depth, 30.0) ** 2
        height = (m[:, 65 * role + 54] @ np.r_[CENTER, 1])[:, 2]
        cost += 6 * np.minimum(0.0, height[:, None] - 7 + depth * AXES[:, 2]) ** 2
        back = np.empty_like(cost, dtype=int)
        size = np.minimum(depth, 12)
        for f in range(1, len(m)):
            prev = cost[f - 1, None, :] + 8 * (1 - cos) * size[f, :, None] * size[f - 1, None, :]
            back[f] = prev.argmin(1)
            cost[f] += prev.min(1) - prev.min()
        path = np.empty(len(m), int)
        path[-1] = cost[-1].argmin()
        for f in range(len(path) - 2, -1, -1):
            path[f] = back[f + 1, path[f + 1]]
        shift = AXES[path] * depth[np.arange(len(m)), path, None]
        hint[:, role * b.count + b.idx["hair"][0]] = gaussian_filter1d(shift, 0.75, axis=0)
    return hint


class FrameRows:
    def __init__(self):
        self.a = []
        self.b = []
        self.f = []
        self.w = []

    def add(self, f, g, b, w=1.0):
        self.a.append(g.reshape(-1, D))
        self.f.append(f)
        self.b.append(b)
        self.w.append(np.broadcast_to(w, len(f)))

    def pack(self, size):
        x = np.concatenate(self.a)
        f = np.concatenate(self.f)
        i, j = np.nonzero(x)
        w = np.concatenate(self.w)
        return sparse.csc_matrix((x[i, j] * w[i], (i, D * f[i] + j)), shape=(len(f), size)), np.concatenate(
            self.b
        ) * w


def jacobian(b, m, h):
    f, i, j, n = h["f"], h["a"], h["b"], h["n"]
    jac = np.zeros((len(h), 2, N))
    for sign, ids in [(1, i), (-1, j)]:
        k = np.flatnonzero(ids >= 0)
        a, p = np.divmod(ids[k], b.nv)
        jac[k, a, :27] += (sign * b.w[p, :, None] * n[k, None, :]).reshape(len(k), 27)
        use = np.flatnonzero(p >= b.offsets[b.idx["hair"][0]])
        if len(use):
            z = k[use]
            flex = (m[f[z], a[use] * 65 + 54, :, :3] @ b.flex[p[use], :, None])[:, :, 0]
            jac[z, a[use], 27] += sign * (flex * n[z]).sum(1)
    return jac


def penalty(count, step):
    # Minimize departure from the recorded pose, velocity and acceleration.
    eye = sparse.eye(count, format="csr")
    v = (eye[1:] - eye[:-1]) / step
    a = (v[1:] - v[:-1]) / step
    time = eye + 11 * (v.T @ v) + 63 * (a.T @ a)
    w = np.diag([8.0, 2.0, 1.0, 1.65, 0.96, 1.35, 1.65, 0.96, 1.35])
    for i, j, weight in [
        (1, 0, 1.45),
        (2, 1, 4.0),
        (3, 1, 9.0),
        (6, 1, 9.0),
        (4, 3, 1.0),
        (7, 6, 1.0),
        (5, 4, 1.0),
        (8, 7, 1.0),
    ]:
        delta = np.eye(9)[i] - np.eye(9)[j]
        w += weight * np.outer(delta, delta)
    block = np.zeros((N, N))
    block[:27, :27] = np.kron(w, np.eye(3))
    block[2, 2] += 60
    block[27, 27] = 0.038
    return sparse.kron(time, sparse.kron(sparse.eye(2), block)).tocsc()


def bounds(rows, d, reach, m, b):
    length = FrameRows()
    fs = np.arange(len(d))
    for a in (0, 1):

        def col(f):
            return np.zeros((len(f), 2, N))

        actor = m[:, 65 * a : 65 * a + 65]
        up = unit(actor[:, 4, :, 2])
        base = actor[:, 53] @ [0.0, -36.84, 149.047, 1.0]
        skull = actor[:, 54] @ [0.0, -34.44, 156.977, 1.0]
        link = skull - base
        span = np.linalg.norm(link, axis=1)
        g = col(fs)
        g[:, a, 6:9] = unit(link)
        g[:, a, 3:6] = -unit(link)
        rows.add(fs, g, 7.75 - span, 2.0)
        rows.add(fs, -g, span - 11.70, 2.0)
        chin = actor[:, 54] @ [0.0, -27.0, 149.6, 1.0]
        for lip in b.lips:
            weights = lip["weights"]
            slots = lip["joints"]
            cloth = np.einsum("fkml,l,k->fm", actor[:, slots], np.r_[lip["position"], 1], weights)
            gap = ((chin - cloth) * up).sum(1)
            g = col(fs)
            g[:, a, 6:9] = up
            for j, w in zip(slots, weights):
                block = {54: 2, 4: 1, 53: 1, 5: 3, 29: 6}.get(int(j), 0)
                g[:, a, 3 * block : 3 * block + 3] -= w * up
            rows.add(fs, g, 0.11 - gap, 2)
        u = d[:, a, :27].reshape(len(d), 9, 3)
        for k in [0, 1]:
            root = 3 + 3 * k
            chain = u[:, root : root + 3]
            part = reach[:, a * 2 + k]
            now = part + np.diff(chain, axis=1)
            for i, (lo, hi) in enumerate(((20.42, 30.54), (19.1, 29.8))):
                j = 3 * (root + i)
                axis = unit(now[:, i])
                norm = np.linalg.norm(now[:, i], axis=1)
                g = col(fs)
                g[:, a, j : j + 3] = -axis
                g[:, a, j + 3 : j + 6] = axis
                length.add(fs, g, np.linalg.norm(part[:, i], axis=1) - norm, 4)
                rows.add(fs, g, lo - norm, 1.6)
                rows.add(fs, -g, norm - hi, 1.6)
                # Avoid shearing a sleeve flat.
                joint = 6 + 24 * k + a * 65 + i
                arm = m[:, joint, :, :3]
                vol = np.linalg.det(arm)
                axis = np.cross(arm[:, :, 1], arm[:, :, 2]) * (1 - 2 * k)
                h = col(fs)
                h[:, a, j : j + 3] = -axis
                h[:, a, j + 3 : j + 6] = axis
                rows.add(fs, h, 24.35 * (0.393 - vol))
            # Keep the palm ahead of its cuff.
            forward = unit(m[:, a * 65 + 8 + k * 24, :, :3] @ np.array([11.54 * (1 - 2 * k), 1.51, -0.47]))
            g = col(fs)
            g[:, a, j : j + 3] = -forward
            g[:, a, j + 3 : j + 6] = forward
            rows.add(fs, g, -1.7 - (forward * now[:, 1]).sum(1))
        for i, j, bound in [(2, 1, 4.0), (1, 0, 8.0), (3, 1, 4.0), (6, 1, 4.0), (0, -1, 6.0)]:
            v = u[:, i] - u[:, j] if j >= 0 else u[:, i]
            s = np.linalg.norm(v, axis=1)
            f = fs[s > bound * 0.6]
            if len(f):
                normal = unit(v[f])
                g = col(f)
                g[:, a, i * 3 : i * 3 + 3] = -normal
                if j >= 0:
                    g[:, a, j * 3 : j * 3 + 3] = normal
                rows.add(f, g, s[f] - bound, 0.4)
        g = col(fs)
        g[:, a, 27] = 1.0
        rows.add(fs, g, -d[:, a, 27], 1.5)
        rows.add(fs, -g, d[:, a, 27] - 14, 2.0)
        g = col(fs)
        g[:, a, 2] = 1.0
        rows.add(fs, g, -0.09 - u[:, 0, 2], 2.0)
        rows.add(fs, -g, u[:, 0, 2] - 0.09, 2.0)
    return length


def update(rows, d, cost, length, step):
    relax = (1.0, 0.73, 0.47, 0.25, 0.13, 0.07, 0.03, 0.012, 0.004, 0.001, 0.0)[min(10, step)]
    a, b = rows.pack(d.size)
    g, h = length.pack(d.size)
    q = cost + g.T @ g
    c = relax * (cost @ d.ravel()) - min(1.0, 3 * relax) * (g.T @ h)
    # Nonnegative penetration slacks for the first, deeply overlapping pose.
    pressure = (7, 16, 45, 140, 350, 800, 1800, 4200)[min(7, step)]
    obj = sparse.block_diag((q, sparse.eye(len(b)) * pressure))
    con = sparse.hstack((-a, -sparse.eye(len(b))), format="csc")
    st = clarabel.DefaultSettings()
    st.verbose = False
    st.direct_solve_method = "qdldl"
    st.max_threads = 1
    st.tol_gap_abs = st.tol_gap_rel = st.tol_feas = 1e-5
    r = clarabel.DefaultSolver(
        sparse.triu(obj, format="csc"),
        np.r_[c, np.zeros(len(b))],
        con,
        -b,
        [clarabel.NonnegativeConeT(len(b))],
        st,
    ).solve()
    if r.status not in (clarabel.SolverStatus.Solved, clarabel.SolverStatus.AlmostSolved):
        raise ValueError(r.status)
    return d + np.array(r.x[: d.size]).reshape(d.shape)


def step_contacts(b, m, d, h, step):
    rows = FrameRows()
    p = h["pair"]
    category = b.kinds[p]
    keep = (h["gap"] < 0.42) | (category == "grip") | (category == "hair")
    h = h[keep]
    cat = category[keep]
    f = h["f"]
    p = h["pair"]
    gap = h["gap"]
    floor = cat == "floor"
    sleeve = cat == "sleeve"
    hand = cat == "grip"
    head = cat == "hair"
    own = cat == "own"
    hidden = own & ((b.pairs[p, 0] % b.count == b.idx["p0"][0]) | (b.pairs[p, 0] % b.count == b.idx["p1"][0]))
    own &= ~hidden
    target = np.select(
        [floor, cat == "mat", cat == "hairfloor", head, sleeve, hand],
        [-2.78, -2.5, -2.7, 0.225, 0.16, 0.11],
        0.095,
    )
    w = np.ones(len(h))
    w[own] = 0.7
    w[hidden] = 0
    w[head] = 1.08
    if step == 0:
        w[head] = 0.68
    error = target - gap
    main = ~hidden
    jac = jacobian(b, m, h)
    rows.add(f, jac, error, w)
    return rows, error[main], h, jac


def solve(b, src, slug):
    n = len(src)
    stride = 1
    c = penalty(n, stride)
    d = np.zeros((n, 2, N))
    d[:, :, HAIR] = 14.0
    reach = np.stack([s.reach(src[:, 65 * (k // 2) :]) for k, s in enumerate(b.sleeves)], axis=1)
    for step in range(17):
        m = palette(src, d, b.sleeves)
        hint = None
        if not step:
            hits, dist = b.detect(m, refine=0, deep=True)
            hint = paths(b, m, hits, dist)
        h = b.detect(m, hints=hint, refine=2 if step < 4 else 4)
        rows, errs, h, jac = step_contacts(b, m, d, h, step)
        if slug == "elbow-escape-fish-hook":
            f = np.arange(150, 232)
            v = (
                m[f, 7] @ np.array([46.30, -40, 142.55, 1]) + m[f, 8] @ np.array([70.65, -39.24, 142.55, 1])
            ) * 0.5 - m[f, 119] @ np.array([0, -34.4, 157, 1])
            for direction, limit in [(unit(v), 17.55), (np.array([0, -1, 0]), 8.45)]:
                g = np.zeros((len(f), 2, N))
                g[:, 0, 12:15] = g[:, 0, 15:18] = direction * 0.5
                g[:, 1, 6:9] = -direction
                rows.add(f, g, limit - (v * direction).sum(1))
        if slug == "straight-armlock-mount":
            # The opening viewer scales the hands about the wrist.
            ix = np.flatnonzero((h["f"] < 83) & (b.kinds[h["pair"]] == "grip"))
            f = h["f"][ix]
            slack = np.zeros(len(f))
            for id, sign in (("a", 1), ("b", -1)):
                a, p = np.divmod(h[id][ix], b.nv)
                for k in (0, 1):
                    ids = b.idx["p" + str(k)]
                    use = np.flatnonzero((p >= b.offsets[ids[0]]) & (p < b.offsets[ids[-1] + 1]))
                    if not len(use):
                        continue
                    vert = b.v[h[id][ix[use]]]
                    pos = m[f[use], 65 * a[use] + 8 + 24 * k] @ np.r_[b.sleeves[k].pivots[2], 1]
                    xyz = np.column_stack((vert["position"], np.ones(len(use))))
                    hand = (m[f[use, None], vert["joints"]] @ xyz[:, None, :, None])[..., 0]
                    vec = (hand * vert["weights"][:, :, None]).sum(1) - pos
                    slack[use] += 0.08 * np.maximum(0, sign * (vec * h["n"][ix[use]]).sum(1))
            rows.add(f, jac[ix], 0.24 + slack - h["gap"][ix])
        lengths = bounds(rows, d, reach, m, b)
        if step < 8:
            active = np.isin(b.kinds[h["pair"]], ["grip"]) & (h["gap"] < 1.4) & (h["gap"] > -0.45)
            if active.any():
                lengths.add(h["f"][active], jac[active], 0.13 - h["gap"][active], 3)
        if errs.max(initial=0) < 0.062 and step >= 5:
            break
        trial = update(rows, d, c, lengths, step)
        if slug == "straight-armlock-mount" and step >= 4:
            jump = np.linalg.norm((trial - d)[:, :, :27].reshape(n, -1, 3), axis=2).max(1)
            damping = np.maximum(1.0, maximum_filter1d(jump, 7) / 1.4)
            trial = d + (trial - d) / damping[:, None, None]
        d = trial
        d[:, :, 27] = d[:, :, 27].clip(0, 14)
    return palette(src, d, b.sleeves), d


# Small strain in the moving coordinate system of each head.
basis = np.zeros((9, 3, 3))
for k, (i, j) in enumerate([(0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)]):
    basis[k, i, j] = basis[k, j, i] = 0.85
bias = np.zeros((9, 3))
bias[6:] = np.eye(3) * 12


def shape(src, x):
    m = src.copy()
    for a in [0, 1]:
        r = src[:, 65 * a + 54, :, :3]
        q = r @ np.einsum("nk,kij->nij", x[:, a], basis)
        m[:, 65 * a, :, :3] = r + q
        m[:, 65 * a, :, 3] = (
            src[:, 65 * a + 54, :, 3] + (r @ (x[:, a] @ bias)[:, :, None])[:, :, 0] - q @ CENTER
        )
    return m


def strain(n):
    # Prevent both inversion and excessive stretching along free axes.
    from itertools import product

    axes = np.array([p for p in product([-1, 0, 1], repeat=3) if any(p)], float)
    axes /= np.linalg.norm(axes, axis=1, keepdims=True)
    radial = np.einsum("vi,kij,vj->vk", axes, basis, axes) + axes @ bias.T / 16
    return sparse.kron(sparse.eye(n * 2), np.vstack((radial, -radial)), format="csc"), np.tile(
        np.repeat([0.065, 0.855], len(axes)), 2 * n
    )


def restore(b, m, d):
    count = len(m)
    x = np.zeros((count, 2, 9))
    x[:, :, :3] = -d[:, :, 27, None] / 14
    initial = x.copy()
    ids = np.isin(b.kinds, ["hair", "hairfloor"])
    import copy

    bound = copy.copy(b)
    bound.pairs = b.pairs[ids]
    bound.margins = b.margins[ids].copy()
    bound.actions = bound.pairs
    bound.margins[bound.margins > 0] = 1.15
    bound.margins[bound.margins < 0] = -2.1
    v = b.v[: b.nv]
    dp = np.einsum("kij,vj->vki", basis, v["position"] - CENTER) + bias[None]
    dp *= v["weights"][:, 1, None, None]
    eye = sparse.eye(count, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    q = sparse.kron(
        eye + 34 * vel.T @ vel + 204 * acc.T @ acc,
        sparse.diags([1, 1, 1, 3, 3, 3, 5, 5, 5] * 2, dtype=float),
        format="csc",
    )
    A, t = strain(count)
    settings = clarabel.DefaultSettings()
    settings.verbose = False
    settings.max_threads = 1
    settings.direct_solve_method = "qdldl"
    settings.tol_gap_abs = settings.tol_gap_rel = settings.tol_feas = 2e-5
    blank = np.zeros(x.size)
    fallback = np.zeros((len(m), 2))
    for iteration in range(19):
        h = bound.detect(shape(m, x), refine=4)
        f = h["f"]
        need = np.where(h["b"] >= 0, 0.135, -2.88) - h["gap"]
        if iteration >= 2 and need.max(initial=0) < 0.071:
            break
        if iteration >= 9:
            # Preserve the previously fitted solution wherever a strand
            # is tightly wedged between multiple surfaces.
            if iteration == 9:
                expanded = x.copy()
            use = need > 0.068
            for key in ("a", "b"):
                a, i = np.divmod(h[key], b.nv)
                pick = use & (h[key] >= 0) & (i >= b.offsets[b.idx["hair"][0]])
                if not pick.any():
                    continue
                j, k = f[pick], a[pick]
                amount = np.minimum(1.0, fallback[j, k] + (0.23 if iteration < 15 else 1))
                for role in [0, 1]:
                    sel = k == role
                    if not sel.any():
                        continue
                    curve = amount[sel] * np.exp(-0.5 * ((np.arange(count)[:, None] - j[sel]) / 4.8) ** 2)
                    fallback[:, role] = np.maximum(fallback[:, role], curve.max(1))
            x = expanded + (initial - expanded) * fallback[:, :, None]
            continue
        sel = np.flatnonzero(need > (-0.43 if iteration == 0 else 0.012))
        if len(sel):
            h = h[sel]
            f = f[sel]
            grad = np.zeros((len(h), 2, 9))
            for sign, name in ((1, "a"), (-1, "b")):
                a, i = np.divmod(h[name], b.nv)
                u = np.flatnonzero((h[name] >= 0) & (i >= b.offsets[b.idx["hair"][0]]))
                local = m[f[u], a[u] * 65 + 54, :, :3].transpose(0, 2, 1)
                normal = local @ h["n"][u, :, None]
                grad[u, a[u]] += sign * (dp[i[u]] @ normal)[:, :, 0]
            hh = -grad.reshape(len(h), 18)
            ix, j = np.nonzero(hh)
            g = sparse.csc_matrix((hh[ix, j], (ix, 18 * f[ix] + j)), shape=(len(h), x.size))
            # Keep each cut feasible at the initial contact pose.
            upper = np.maximum(g @ x.ravel() - need[sel], g @ initial.ravel() + 0.0004)
            A = sparse.vstack([A, g], format="csc")
            t = np.r_[t, upper]
        res = clarabel.DefaultSolver(
            sparse.triu(q, format="csc"), blank, A, t, [clarabel.NonnegativeConeT(len(t))], settings
        ).solve()
        if res.status not in (clarabel.SolverStatus.Solved, clarabel.SolverStatus.AlmostSolved):
            raise ValueError(res.status)
        x = np.array(res.x).reshape(x.shape)
    return shape(m, x)


class PairedHair:
    def __init__(self, folder, sleeves, body=None):
        self.contact = Bounds(folder, sleeves, body)

    def fit(self, track, slug):
        src = track.copy()
        if slug == "straight-armlock-mount":
            step_over(src)
        pose, compression = solve(self.contact, src, slug)
        fitted = restore(self.contact, pose, compression)
        if not np.isfinite(fitted).all() or np.linalg.det(fitted[:, [0, 65], :, :3]).min() <= 0:
            raise ValueError(f"{slug}: invalid hair transform")
        track[:] = fitted

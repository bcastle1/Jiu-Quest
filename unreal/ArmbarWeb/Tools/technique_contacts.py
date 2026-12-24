"""Fit both athletes to the final dressed surfaces, in Unreal centimetres."""

import clarabel
import numpy as np
from gi_hair import ARMS, AXES, LEGS, Bounds, mesh, unit
from scipy import sparse
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter1d

# Torso, skull, two sets of shoulder/elbow/wrist and two knee/ankle pairs.
N = 13
D = 6 * N


def anchors():
    # A per-joint affine displacement field. On each segment the displacement
    # interpolates the two endpoints. Hand, fingers, toes and head stay rigid.
    w = np.zeros((67, 4, N))
    w[:, 3, 0] = 1

    def place(joints, col):
        w[joints, 3] = np.eye(N)[col]

    def span(slot, axis, x, y, a, b):
        slope = (np.eye(N)[b] - np.eye(N)[a]) / (y - x)
        w[slot, axis] = slope
        w[slot, 3] = np.eye(N)[a] - slope * x

    for i, f in enumerate((0.33, 0.68, 1), 2):
        w[i, 3, :2] = [1 - f, f]
    place(53, 1)
    place([0, 54, 65, 66], 2)
    controls = [i for chain in ARMS + LEGS for i in chain[1:-1]]
    for k, s in enumerate((1, -1)):
        a = 3 + 3 * k
        root, *bend, end = ARMS[k]
        place(root - 1, a)
        span(root, 0, s * 21.20, s * 46.30115, a, a + 1)
        span(end, 0, s * 46.30115, s * 70.64873, a + 1, a + 2)
        place(bend, a + 1)
        place([j for j in range(end + 1, end + 22) if j not in controls], a + 2)
        b = 9 + 2 * k
        root, *bend, end = LEGS[k]
        span(root, 2, 94.12, 51.2368, 0, b)
        span(end, 2, 51.2368, 5.64683, b, b + 1)
        place(bend, b)
        place([end + 1, end + 2], b + 1)
    return w


def deform(src, offsets):
    w = anchors()
    paired = np.concatenate([w[:65], w[:65], w[65:], w[65:]])
    # Keep the four eye controls beside their corresponding head.
    actor = np.r_[np.arange(130) // 65, 0, 0, 1, 1]
    return np.ascontiguousarray(src + np.einsum("jkq,fjqi->fjik", paired, offsets[:, actor]), dtype="f")


class Contacts(Bounds):
    capacity = 700

    def __init__(self, folder, sleeves):
        super().__init__(folder, sleeves)
        v = self.v[: self.nv]
        self.weight = np.einsum(
            "vjkq,vk,vj->vq",
            anchors()[np.where(v["joints"] >= 130, v["joints"] - 65, v["joints"])],
            np.c_[v["position"], np.ones(len(v))],
            v["weights"],
        )
        name = np.empty(self.count, "U10")
        for key, groups in self.idx.items():
            name[groups] = key

        self.actions = [
            row
            for row in self.actions
            if row[4] == row[5]
            and row[7] is not None
            and not (row[2] == "own" and row[0] % self.count == self.idx[row[6]][0])
        ]
        for i in range(self.count):
            for j in range(self.count):
                self.actions.append((i, j + self.count, "pair", 0.6, 0, 1, name[i], name[j]))
        for i in range(self.count * 2):
            self.actions.append((i, -1, "mat", -1.8, i // self.count, -1, name[i % self.count], None))
        self.pairs = np.array([r[:2] for r in self.actions], "i4")
        self.kinds = np.array([r[2] for r in self.actions])
        self.margins = np.array([r[3] for r in self.actions], "f")

        # Coarse sections used to choose a shared exit for a buried limb.
        self.group = np.zeros(self.count, int)
        for k in range(2):
            self.group[self.idx["s" + str(k)]] = np.array([3] * 5 + [4] * 4) + 3 * k
            self.group[self.idx["p" + str(k)]] = 5 + 3 * k
            self.group[self.idx["body"][k * 6 : k * 6 + 6]] = 11 + 3 * k
            self.group[self.idx["leg"][k * 13 : k * 13 + 13]] = np.array([10] * 6 + [9] * 5 + [0] * 2) + 3 * k
        self.group[self.idx["face"]] = self.group[self.idx["hair"]] = 2
        self.group[self.idx["coat"][3:13]] = self.group[self.idx["body"][12:]] = 1
        i, j = self.pairs.T % self.count
        self.region = self.group[i] * 16 + self.group[j]
        self.hands = np.isin(self.group[i], [5, 8]) | np.isin(self.group[j], [5, 8])

    def seed(self, src):
        # Cast rays through the combined support planes of all cells at the
        # same contact. A single exit keeps the knee on one side of the gi.
        h, dist = self.detect(src, refine=0, deep=True)
        use = (self.kinds[h["pair"]] == "pair") & (h["gap"] < -0.1)
        cells, margin = h[use], dist[use]
        axes = AXES[::2]
        cosine = axes @ AXES.T
        region = self.region[cells["pair"]]
        key = cells["f"] * 256 + region
        keys, idx = np.unique(key, return_inverse=True)
        depth = np.zeros((len(keys), len(axes)), "f")
        for start in range(0, len(key), 256):
            sel = slice(start, start + 256)
            cost = 1 / (cosine[None] / (0.16 - margin[sel, None, :])).max(2)
            np.maximum.at(depth, idx[sel], cost)
        direction = np.zeros((len(keys), 3))
        for r in np.unique(region):
            j = np.flatnonzero(keys % 256 == r)
            t = keys[j] // 256
            path = np.zeros((len(src), len(axes)))
            path[t] = depth[j]
            cost = np.minimum(38, path) ** 2
            mag = np.minimum(9, path)
            angle = 9 * (1 - axes @ axes.T)
            parent = np.empty(cost.shape, int)
            for f in range(t[0] + 1, t[-1] + 1):
                options = cost[f - 1] + angle * mag[f, :, None] * mag[f - 1]
                parent[f] = options.argmin(1)
                cost[f] += options.min(1) - options.min()
            choice = np.zeros(len(src), int)
            choice[t[-1]] = cost[t[-1]].argmin()
            for f in range(t[-1] - 1, t[0] - 1, -1):
                choice[f] = parent[f + 1, choice[f + 1]]
            vec = axes[choice] * path[np.arange(len(src)), choice, None]
            direction[j] = gaussian_filter1d(vec, 1.1, axis=0)[t]
        pick = (margin + direction[idx] @ AXES.T).argmax(1)
        # The witness points have yet to change, so apply the initial
        # estimate at the local section centers, then resample the skin.
        cells["gap"] = margin[np.arange(len(key)), pick]
        cells["n"] = AXES[pick]
        h[use] = cells
        return h

    def jac(self, h):
        jac = np.zeros((len(h), 2, N))
        for s, col in ((1, "a"), (-1, "b")):
            valid = np.flatnonzero(h[col] >= 0)
            actor, vert = np.divmod(h[col][valid], self.nv)
            jac[valid, actor] += s * self.weight[vert]
        return jac


class Rows:
    def __init__(self):
        self.items = []

    def add(self, f, j, n, goal, weight=1.0):
        w = np.broadcast_to(weight, len(f))
        self.items.append((f, j.reshape(-1, 2 * N), n * w[:, None], goal * w))

    def build(self, size):
        f, j, n, goal = (np.concatenate(col) for col in zip(*self.items))
        a, b = np.nonzero(j)
        row = np.repeat(a, 3)
        col = ((D * f[a] + 3 * b)[:, None] + np.arange(3)).ravel()
        value = (j[a, b, None] * n[a]).ravel()
        return sparse.csc_matrix((value, (row, col)), shape=(len(f), size)), goal


def limits(m, d, rows, loss):
    f = np.arange(len(m))
    for actor in (0, 1):
        base = 65 * actor
        s = m[:, base : base + 65].astype(float)
        j = np.zeros((len(f), N, 2, N))
        j[:, :, actor] = np.eye(N)

        def distance(a, b, segment, lo, hi, weight, actor=actor, j=j):
            change = d[:, actor, b] - d[:, actor, a]
            axis = unit(segment)
            now = np.linalg.norm(segment, axis=1)
            rest = np.linalg.norm(segment - change, axis=1)
            jac = j[:, b] - j[:, a]
            loss.add(f, jac, axis, rest - now, weight)
            rows.add(f, jac, axis, lo - now, 2)
            rows.add(f, jac, -axis, now - hi, 2)

        distance(1, 2, s[:, 54] @ [0, -34.44, 156.977, 1] - s[:, 53] @ [0, -36.84, 149.047, 1], 7.72, 11.8, 6)
        for k, sign in enumerate((1, -1)):
            a = 3 + k * 3
            arm = 6 + k * 24
            socket = s[:, arm] @ [sign * 21.20, -39.24, 142.55, 1]
            elbow = s[:, arm + 1] @ [sign * 46.30, -40, 142.55, 1]
            wrist = s[:, arm + 2] @ [sign * 70.64873, -39.24, 142.54689, 1]
            distance(a, a + 1, elbow - socket, 20.45, 30.5, 4.0)
            distance(a + 1, a + 2, wrist - elbow, 19.4, 30.0, 4.0)
            forward = unit(s[:, arm + 2, :, :3] @ [sign * 11.54, 1.51, -0.47])
            rows.add(f, j[:, a + 2] - j[:, a + 1], forward, -1.45 - ((wrist - elbow) * forward).sum(1), 2)
            b = 9 + k * 2
            leg = 55 + k * 5
            thigh = s[:, leg] @ [sign * 11.43, -36.3, 94.12, 1]
            knee = s[:, leg + 1] @ [sign * 11.43, -36.31, 51.2368, 1]
            foot = s[:, leg + 2] @ [sign * 11.43, -41.45, 5.64683, 1]
            distance(0, b, knee - thigh, 34, 51, 4.0)
            distance(b, b + 1, foot - knee, 35, 55, 4.0)
            for i, u, v, col, length, vol in [
                (arm, a, a + 1, 0, 25.1 * sign, 0.42),
                (arm + 1, a + 1, a + 2, 0, 24.35 * sign, 0.39),
                (leg, 0, b, 2, -42.88, 0.48),
                (leg + 1, b, b + 1, 2, -45.59, 0.48),
            ]:
                axis = np.cross(s[:, i, :, (col + 1) % 3], s[:, i, :, (col + 2) % 3]) * np.sign(length)
                rows.add(f, j[:, v] - j[:, u], axis, abs(length) * (vol - np.linalg.det(s[:, i, :, :3])), 1.6)
            # Keep feet and hands resting on the mat planted.
            for col, point in [(a + 2, wrist), (b + 1, foot)]:
                use = np.flatnonzero(point[:, 2] - d[:, actor, col, 2] < 9)
                loss.add(use, j[use, col], np.array([[0, 0, 1]]), -d[use, actor, col, 2], 6.0)
        for a, b, bound in [(0, 1, 7.0), (1, 2, 2.1), (1, 3, 3.0), (1, 6, 3.0)]:
            link = d[:, actor, a] - d[:, actor, b]
            length = np.linalg.norm(link, axis=1)
            use = np.flatnonzero(length > bound * 0.55)
            rows.add(use, j[use, b] - j[use, a], unit(link[use]), length[use] - bound, 1.6)


def penalty(count):
    # Penalize deviation, velocity and acceleration across the shared clock.
    # The clavicle follows the chest more closely than the elbow.
    eye = sparse.eye(count, format="csr")
    vel = eye[1:] - eye[:-1]
    acc = vel[1:] - vel[:-1]
    time = eye + 12 * vel.T @ vel + 85 * acc.T @ acc
    space = np.diag([3.0, 2.0, 1.0, 1.0, 1.0, 1.3, 1.0, 1.0, 1.3, 1.3, 1.4, 1.3, 1.4])
    for a, b, k in [
        (0, 1, 3),
        (1, 2, 35),
        (1, 3, 24),
        (1, 6, 24),
        (3, 4, 1.5),
        (4, 5, 1.4),
        (6, 7, 1.5),
        (7, 8, 1.4),
        (0, 9, 1.5),
        (9, 10, 1.5),
        (0, 11, 1.5),
        (11, 12, 1.5),
    ]:
        delta = np.eye(N)[a] - np.eye(N)[b]
        space += k * np.outer(delta, delta)
    return (
        sparse.kron(eye, sparse.kron(sparse.eye(2), np.kron(space, np.eye(3))))
        + sparse.kron(time - eye, sparse.eye(D) * 3.0)
    ).tocsc()


def advance(cost, d, rows, loss, step):
    # Start with compliant contact planes. Gradually release the attraction
    # to the recorded pose as the hands and clothing settle into place.
    relax = [1, 0.88, 0.72, 0.53, 0.33, 0.2, 0.09, 0.03, 0.01, 0.003, 0.001, 0][min(step, 11)]
    pressure = [3, 9, 19, 42, 85, 200, 500, 1100, 2400, 6500, 15000][min(10, step)]
    a, b = rows.build(d.size)
    close = b > (-3.5 if step < 5 else -0.65)
    a, b = a[close], b[close]
    g, h = loss.build(d.size)
    obj = sparse.block_diag((cost + g.T @ g, sparse.eye(len(b)) * pressure))
    rhs = relax * (cost @ d.ravel()) - min(1, relax * 3) * (g.T @ h)
    settings = clarabel.DefaultSettings()
    settings.verbose = False
    settings.direct_solve_method = "qdldl"
    settings.max_threads = 1
    settings.tol_gap_abs = settings.tol_gap_rel = settings.tol_feas = 2e-5
    r = clarabel.DefaultSolver(
        sparse.triu(obj, format="csc"),
        np.r_[rhs, np.zeros(len(b))],
        sparse.hstack((-a, -sparse.eye(len(b))), format="csc"),
        -b,
        [clarabel.NonnegativeConeT(len(b))],
        settings,
    ).solve()
    if r.status not in (clarabel.SolverStatus.Solved, clarabel.SolverStatus.AlmostSolved):
        raise ValueError(r.status)
    return d + np.asarray(r.x[: d.size]).reshape(d.shape)


def skin(v):
    j, w = v["joints"], v["weights"]
    link = np.zeros((len(v), 65))
    np.add.at(link, (np.arange(len(v))[:, None], j), w)
    return sparse.csr_matrix(
        (link[:, :, None] * np.c_[v["position"], np.ones(len(v))][:, None]).reshape(len(v), -1)
    )


def posed(coeff, m):
    return (coeff @ m.transpose(1, 3, 0, 2).reshape(260, -1)).reshape(coeff.shape[0], len(m), 3)


class Cloth:
    """Linearized seam, neckline and support constraints of the fitted gi."""

    def __init__(self, folder):
        self.folder = folder
        self.anchors = anchors()[:65].reshape(-1, N)
        jacket, _ = mesh(folder, "jacket")
        self.collar = skin(
            jacket[[11288, 11146, 11176, 11098, 3128, 11144, 3076, 11100, 3443, 3465, 3478, 3756, 3786, 3798]]
        )
        self.edges = []
        for part in ("jacket", "pants", "body"):
            v, triangles = mesh(folder, part)
            x, _, z = v["position"].T
            pairs = np.column_stack((triangles.ravel(), np.roll(triangles, 1, axis=1).ravel()))
            for mask, limit in (
                [((z >= 67) & (z <= 96), 3.25)]
                if part != "body"
                else [((abs(x) > 64.32) & (abs(x) < 71.84), 2.0), ((z > 7.53) & (z < 15.05), 1.6)]
            ):
                p = np.unique(np.sort(pairs[mask[pairs].all(1)], axis=1), axis=0)
                edge = skin(v[p[:, 0]]) - skin(v[p[:, 1]])
                gap = np.linalg.norm(v["position"][p[:, 0]] - v["position"][p[:, 1]], axis=1) * limit
                use = (np.linalg.norm(edge @ self.anchors, axis=1) > 1.0e-6) & (gap > 0.0002)
                self.edges.append((edge[use], gap[use]))

    def fit(self, rows, m):
        for a in (0, 1):
            self.fit_actor(rows, m[:, 65 * a : 65 * a + 65].astype(float), a)

    def fit_actor(self, rows, actor, a):
        up = unit(actor[:, 4, :, 2])
        pts = posed(self.collar, actor)
        w = self.collar @ self.anchors

        def rule(f, j, n, err, weight=12.0):
            if not len(f):
                return
            v = np.zeros((len(f), 2, N))
            v[:, a] = j
            rows.add(f, v, n, err, weight)

        def above(i, j, margin=0.012):
            err = margin - ((pts[i] - pts[j]) * up).sum(1)
            f = np.flatnonzero(err > -0.15)
            rule(f, w[i] - w[j], up[f], err[f])

        def seam(i, j, lo, hi):
            dx = pts[i] - pts[j]
            length = np.linalg.norm(dx, axis=1)
            f = np.flatnonzero(length > hi - 0.2)
            rule(f, w[j] - w[i], unit(dx[f]), length[f] - hi)
            if lo:
                f = np.flatnonzero(length < lo + 0.2)
                rule(f, w[i] - w[j], unit(dx[f]), lo - length[f])

        for i in range(0, 8, 2):
            above(i + 1, i, -3.28 if i < 4 else -3.98)
            seam(i, i + 1, 0, 3.98 if i < 4 else 4.48)
        for i in (8, 11):
            above(i, i + 1)
            above(i + 1, i + 2)
            seam(i + 1, i + 2, 1.93, 4.97)
            chin = actor[:, 54] @ [0, -27, 149.6, 1]
            err = 0.04 - ((chin - pts[i]) * up).sum(1)
            f = np.flatnonzero(err > -0.3)
            rule(f, np.eye(N)[2] - w[i], up[f], err[f])
        for edge, limit in self.edges:
            for start in range(0, len(actor), 72):
                x = posed(edge, actor[start : start + 72])
                length = np.linalg.norm(x, axis=2)
                p, f = np.where(length > limit[:, None] * 0.968)
                if len(p):
                    rule(
                        start + f,
                        edge[p] @ self.anchors,
                        -unit(x[p, f]),
                        length[p, f] - limit[p] * 0.993,
                        10 / np.maximum(0.04, limit[p]),
                    )


def sleeve_grip(rows, folder, m):
    # Hip Toss: the left hand rides the opposing right sleeve through the turn.

    from scipy.spatial import cKDTree

    ids, w = [], []
    for part, factor, bound, actor in [("body", 1, 70.3, 0), ("jacket", -1, 30.0, 1)]:
        v, t = mesh(folder, part)
        c = skin(v[np.unique(t[(v["position"][t, 0] * factor > bound).all(1)])])
        ids.append(posed(c, m[:, actor * 65 : actor * 65 + 65]))
        w.append(c @ anchors()[:65].reshape(-1, N))
    left, right = ids
    p, q = [], []
    for f in range(len(m)):
        dist, ix = cKDTree(right[:, f]).query(left[:, f])
        index = np.argmin(dist)
        p.append(index)
        q.append(ix[index])
    f = np.arange(len(m))
    v = left[p, f] - right[q, f]
    jac = np.stack([w[0][p], -w[1][q]], axis=1)
    rows.add(f, jac, -unit(v), np.linalg.norm(v, axis=1) - 0.64, 2.0)


# Use the actual elbow bend and pressure table. Only positions are needed
# for the support planes, so skip the player's area-weighted normal pass.
BEND = """
import {readFileSync, writeFileSync} from 'node:fs';
import {sleeveBend,sleeveContacts} from './src/unreal/sleeveBend.js';
const pressure = sleeveContacts(readFileSync('unreal/ArmbarWeb/Source/ArmbarWeb/SleeveContacts.inl','utf8'),process.argv[1]);
const n=Number(process.argv[2]), data=readFileSync(0);
const v=new Float32Array(data.buffer,data.byteOffset,n*13);
const j=new Uint16Array(data.buffer,data.byteOffset,n*26);
const m=new Float32Array(data.buffer,data.byteOffset+n*52,(data.length-52*n)/4);
const frames=m.length/(134*12), start=Number(process.argv[3]);
const out=new Float32Array(frames*2*n*3);
let r=0;
for(let f=0;f<frames;f++)for(let a=0;a<2;a++){
  const base=(f*134+a*65)*12;
  const left=sleeveBend(m,base,1,pressure[start+f]?.[a]?.[0]);
  const right=sleeveBend(m,base,-1,pressure[start+f]?.[a]?.[1]);
  for(let i=0;i<n;i++,r+=3){
    const k=i*13,x=v[k],y=v[k+1],z=v[k+2];
    for(let axis=0;axis<3;axis++){
      let p=0;
      for(let q=0;q<4;q++){
        const offset=base+j[i*26+14+q]*12+4*axis;
        p+=v[k+9+q]*(x*m[offset]+y*m[offset+1]+z*m[offset+2]+m[offset+3]);
      }
      out[r+axis]=p;
    }
    (x>0?left:right).adjust(x,out,r,y,z);
  }
}
writeFileSync(1,Buffer.from(out.buffer));
"""


def draped(b, m, slug, start=0):
    import subprocess

    from pack_armbar import ROOT

    first = b.offsets[b.idx["s0"][0]]
    end = b.offsets[b.idx["s1"][-1] + 1]
    rest = b.v[first:end]
    run = subprocess.run(
        ["node", "--input-type=module", "-e", BEND, slug, str(len(rest)), str(start)],
        input=rest.tobytes() + m.tobytes(),
        cwd=ROOT.parents[1],
        stdout=subprocess.PIPE,
        check=True,
    )
    posed = np.frombuffer(run.stdout, "<f4").reshape(len(m), 2, len(rest), 3)
    # Feed the two already-draped panels to the same support-plane routine
    # using a single coordinate frame. Restore the original bind for the
    # next iteration. The derivative follows the underlying sleeve anchors.
    v = b.v
    b.v = v.copy()
    involved = np.isin(b.pairs % b.count, np.r_[b.idx["s0"], b.idx["s1"]]).any(1)
    hits = []
    try:
        frames = m[:, [1, 66]]
        inv = np.linalg.inv(frames[:, :, :, :3])
        panels = b.v.reshape(2, b.nv)[:, first:end]
        panels["joints"] = 0
        panels["weights"] = 0
        panels["joints"][:, :, 0] = [[1], [66]]
        panels["weights"][:, :, 0] = 1
        for f in range(len(m)):
            panels["position"] = (posed[f] - frames[f, :, None, :, 3]) @ inv[f].transpose(0, 2, 1)
            h = b.detect(m[f : f + 1], refine=3)
            h = h[involved[h["pair"]]]
            h["f"] = f
            hits.append(h)
    finally:
        b.v = v
    return np.concatenate(hits)


def floor_limits(b, src):
    floor = np.full((len(src), len(b.actions)), -2.48, "f")
    h = b.detect(src, refine=1)
    mat = b.kinds[h["pair"]] == "mat"
    floor[h["f"][mat], h["pair"][mat]] = np.minimum(h["gap"][mat] - 0.005, -2.48)
    return floor


def planes(b, h, floor, slack, grouped=False, finish=False):
    p = h["pair"]
    f = h["f"]
    pair = b.kinds[p] == "pair"
    mat = b.kinds[p] == "mat"
    margin = np.where(b.hands[p], 0.075, 0.11) if finish else np.where(b.hands[p], 0.105, 0.16)
    err = np.where(mat, floor[f, p], margin) - h["gap"]
    keep = np.flatnonzero(err > -slack)
    if grouped:
        # During the initial pass give each patch one vote, independent
        # of tessellation. Restore all constraints for the final fitting.
        sel = keep[~mat[keep]]
        order = sel[np.argsort(-err[sel])]
        _, idx = np.unique(
            f[order] * 1024 + b.region[p[order]] + (~pair[order]) * 256 + (h["a"][order] // b.nv) * 512,
            return_index=True,
        )
        keep = np.r_[order[idx], keep[mat[keep]]]
    rows = Rows()
    rows.add(f[keep], b.jac(h[keep]), h["n"][keep], err[keep], 1 + mat[keep])
    gap = h["gap"][pair].min(initial=1)
    return rows, err, gap


def initial(b, src):
    cost = penalty(len(src))
    d = np.zeros((len(src), 2, N, 3))
    floor = floor_limits(b, src)
    for step in range(18):
        m = deform(src, d)
        h = b.seed(src) if step == 0 else b.detect(m, refine=2 if step < 5 else 4)
        if step == 0:
            p = h["pair"]
            grips = h[(b.kinds[p] == "pair") & b.hands[p] & (h["gap"] < 0.45) & (h["gap"] >= -0.1)]
            jj = b.jac(grips)
        rows, err, _ = planes(b, h, floor, 0.22, step < 6)
        loss = Rows()
        if len(grips):
            delta = np.einsum("raj,rajk->rk", jj, d[grips["f"]])
            for axis in np.eye(3):
                loss.add(grips["f"], jj, axis[None], -delta @ axis, 1.75)
        limits(m, d, rows, loss)
        if step >= 11 and err.max(initial=0) < 0.015:
            break
        d = advance(cost, d, rows, loss, step)
    return m


def limit_motion(step, radius):
    # Both partners share the trust region so they cannot switch sides
    # just because one contact normal changed on a single frame.
    size = np.linalg.norm(step, axis=-1).max(axis=(1, 2))
    return step * np.minimum(1.0, radius / np.maximum(0.01, size[:, None, None, None]))


def coarse(b, src):
    # Choose the path through a deeply interlocked pose on a quarter-second
    # grid, then use it as the starting point for the full 24 Hz fit.
    keys = np.unique(np.r_[np.arange(0, len(src), 6), len(src) - 1])
    x = src[keys]
    cost = penalty(len(x))
    d = np.zeros((len(x), 2, N, 3))
    floor = floor_limits(b, x)
    best = np.inf
    for it in range(24):
        m = deform(x, d)
        h = b.seed(m) if it <= 5 or it % 2 == 0 else b.detect(m, refine=2)
        rows, err, gap = planes(b, h, floor, 0.32, True)
        loss = Rows()
        limits(m, d, rows, loss)
        score = np.maximum(err, 0) @ np.maximum(err, 0) + 0.0001 * np.sum(d * d)
        if score < best:
            best, fit = score, d.copy()
        if it >= 11 and gap >= -0.25:
            break
        step = advance(cost, d, rows, loss, min(7, it // 2 + 2)) - d
        d += limit_motion(step, 9 if it < 6 else 4)
    return PchipInterpolator(keys, fit)(np.arange(len(src)))


def displacement(src, m):
    # Read the translations back from the float32 palette. Cloth helper
    # bones share the joint displacement at the elbow and knee rings.
    joints = np.array([1, 4, 54, 5, 12, 8, 29, 36, 32, 24, 57, 48, 62])
    shift = (m - src)[:, :, :, 3]
    return np.stack([shift[:, joints + a] for a in (0, 65)], axis=1).astype(float)


def ease(f, a, b):
    t = np.clip((f - a) / (b - a), 0, 1)
    return t * t * (3.0 - 2.0 * t)


def sweep_hair(m):
    # As the chins lift, a long bob can brush the other athlete's updo.
    # Compress the loose strands toward the scalp on the contact side.
    # The far side pivots 12 cm behind the scalp centre. Roots stay on 54.
    f = np.arange(len(m))
    pressure = 0.15 * ease(f, 51, 64) * ease(f, 78, 70)
    scalp = [0, -33.2, 164.2, 1]
    center = m[:, 54] @ scalp
    axis = (m[:, 119] @ scalp - center) * [1, 1, 0.5]
    axis /= np.maximum(np.linalg.norm(axis, axis=1, keepdims=True), 1e-6)
    depth = np.einsum("fi,fij->fj", axis, m[:, 0])
    depth[:, 3] += 12 - np.einsum("fi,fi->f", axis, center)
    m[:, 0] -= np.einsum("f,fi,fj->fij", pressure, axis, depth)


def guide_arm(src, d):
    # Keep the choking arm on the chin side throughout the transfer.
    f = np.arange(len(src))
    skull = src[:, 119] @ [0, -34.44, 156.977, 1]
    elbow = src[:, 31] @ [-46.30115, -40, 142.55, 1]
    wrist = src[:, 32] @ [-70.64873, -39.24, 142.55, 1]
    phase = ease(f, 0, 35)[:, None]
    d[:, 0, 1:9] = 0
    d[:, 0, 7] = skull + d[:, 1, 2] - elbow + [2, 18, -9] + phase * [1, 2, 9]
    d[:, 0, 8] = skull + d[:, 1, 2] - wrist + [3, 18, 14] + phase * [-4, -13, 6]
    d[:, 0, 6] = d[:, 0, 7] * 0.5
    d[:, 0, 4:6] = d[:, 1, 2, None] + ease(f, 60, 81)[:, None, None] * [[1, -10, 5], [0, -9, 6]]


def holds(loss, d, base, slug, m):
    # Preserve crossed ankles, the triangle behind the knee and the hands
    # on the head. Frame numbers are on the recorded 24 Hz clock.
    f = np.arange(len(d))

    def bind(i, other, j, goal, w):
        jac = np.zeros((len(f), 2, N))
        jac[:, 0, i] = 1
        jac[:, other, j] = -1
        diff = goal - (d[:, 0, i] - d[:, other, j])
        for axis in np.eye(3):
            loss.add(f, jac, axis[None], diff @ axis, w)

    if slug == "rear-naked-choke":
        for i in [7, 8]:
            bind(i, 1, 2, base[:, 0, i] - base[:, 1, 2], 7.0)
    if slug == "triangle-choke":
        bind(10, 0, 12, np.zeros(3), 10 * (1 - ease(f, 61, 98)))
        bind(9, 0, 12, np.zeros(3), 11 * ease(f, 164, 205))
        bind(8, 1, 2, np.zeros(3), 5 * ease(f, 190, 211))
        bind(5, 1, 2, np.zeros(3), 5 * ease(f, 80, 99))
    if slug == "double-ankle-sweep":
        bind(10, 0, 12, np.zeros(3), 9 * (1 - ease(f, 45, 70)))

    if slug == "straight-armlock-mount":
        # Keep the posts at mat height, then carry the partner's wrist
        # between the hands and straighten the arm over the hip before release.
        post = 1 - ease(f, 98, 134)
        finish = ease(f, 195, 229) * (1 - ease(f, 274, 302))
        turn = ease(f, 112, 132) * (1 - ease(f, 183, 215))
        for j in (9, 11):
            jac = np.zeros((len(f), 2, N))
            jac[:, 0, j] = 1
            loss.add(f, jac, np.array([[0, 0, 1.0]]), 3.0 - d[:, 0, j, 2], post * 7.0)
        for j in (5, 8):
            jac = np.zeros((len(f), 2, N))
            jac[:, 0, j] = 1
            loss.add(f, jac, np.array([[0, 0, 1.0]]), -d[:, 0, j, 2], post * 6.0)
        for j, op, goal in [(5, 8, [0.0, 0.0, 0.0]), (8, 7, [0.0, 0.0, 0.0]), (0, 7, [2.0, 0.0, -5.0])]:
            bind(j, 1, op, np.asarray(goal), finish * 11.0)
        for j in (5, 8):
            bind(j, 1, 7, np.zeros(3), turn * 4.0)
        for j in (7, 8):
            jac = np.zeros((len(f), 2, N))
            jac[:, 1, j] = 1
            diff = d[:, 1, j] - np.asarray([0.0, 0.0, 8.0 if j == 7 else 11.0])
            for axis in np.eye(3):
                loss.add(f, jac, axis[None], -diff @ axis, finish * 6.0)
        jac = np.zeros((len(f), 2, N))
        jac[:, 1, 6:9] = [0.5, -1, 0.5]
        v = (m[:, 95] @ [-21.2, -39.24, 142.55, 1] + m[:, 97] @ [-70.64873, -39.24, 142.55, 1]) * 0.5 - m[
            :, 96
        ] @ [-46.30115, -40, 142.55, 1]
        for axis in np.eye(3):
            loss.add(f, jac, axis[None], -v @ axis, finish * 9.0)


def settle(b, src, slug, d, cloth, *, start=0, guide=False):
    cost = penalty(len(src))
    floor = floor_limits(b, src)
    if guide and slug == "rear-naked-choke":
        guide_arm(src, d)
    base = d.copy()
    mount = guide and slug == "straight-armlock-mount"
    for it in range(start, 20):
        m = deform(src, d)
        h = b.seed(m) if not guide and it < 5 and it % 2 == 0 else b.detect(m, refine=3 if it < 6 else 4)
        rows, err, gap = planes(b, h, floor, 0.25)
        loss = Rows()
        limits(m, d, rows, loss)
        if guide:
            holds(loss, d, base, slug, m)
        cloth.fit(rows, m)
        if slug == "hip-toss":
            sleeve_grip(rows, cloth.folder, m)
        if (
            it >= (17 if mount else 10)
            and gap >= 0.01
            and err.max(initial=0) < 0.08
            and max(np.max(a[-1], initial=0) for a in rows.items) < 0.015
        ):
            break
        if mount:
            current = d - base
            step = advance(cost, current, rows, loss, min(11, 3 + it // 2)) - current
        else:
            step = advance(cost, d, rows, loss, min(11, it + (1 if guide else 3))) - d
        if np.max(np.linalg.norm(step, axis=-1)) < 0.01 and it >= 10:
            break
        radius = (4 if it < 6 else 1.5) if guide else (5 if it < 6 else 2)
        d += limit_motion(step, radius)
    return m


def finish(b, src, slug, d, cloth):
    # Require clearance on both the raw LBS and the finished bent jacket.
    m = deform(src, d)
    cost = penalty(len(src))
    floor = floor_limits(b, src)
    for it in range(12):
        h = np.r_[draped(b, m, slug), b.detect(m, refine=4)]
        rows, err, gap = planes(b, h, floor, 0.18, finish=True)
        loss = Rows()
        limits(m, d, rows, loss)
        cloth.fit(rows, m)
        if slug == "hip-toss":
            sleeve_grip(rows, cloth.folder, m)
        if (
            gap >= 0.01
            and err.max(initial=0) < 0.095
            and max(np.max(a[-1], initial=0) for a in rows.items[1:]) < 0.015
        ):
            break
        step = advance(cost, d, rows, loss, 11) - d
        if np.max(np.linalg.norm(step, axis=-1)) < 0.006:
            break
        d += limit_motion(step, 1.7)
        m = deform(src, d)
    return m


class PairedContacts:
    def __init__(self, folder, sleeves):
        self.b = Contacts(folder, sleeves)
        self.cloth = Cloth(folder)

    def fit(self, src, slug):
        # Deep wraps can cross to the wrong side of a limb if solved on
        # independent keys. Use a continuous approach to the hold first.
        if slug in {
            "straight-armlock-mount",
            "straight-armlock-guard",
            "triangle-choke",
            "purple-omoplata",
            "hook-sweep",
            "elbow-escape-fish-hook",
            "trap-roll-punch-block",
        }:
            m = settle(self.b, src, slug, coarse(self.b, src), self.cloth)
        else:
            m = initial(self.b, src)
            if slug in {"hip-toss", "guillotine-defense", "standing-headlock-defense", "double-ankle-sweep"}:
                m = settle(self.b, src, slug, displacement(src, m), self.cloth, start=10)
        if slug in {"rear-naked-choke", "triangle-choke", "double-ankle-sweep", "straight-armlock-mount"}:
            m = settle(self.b, src, slug, displacement(src, m), self.cloth, guide=True)
        m = finish(self.b, src, slug, displacement(src, m), self.cloth)
        if slug == "elevator-sweep":
            sweep_hair(m)
        speed = np.linalg.norm(np.diff(displacement(src, m), axis=0), axis=-1)
        if not np.isfinite(m).all() or speed.max(initial=0) > 7.0:
            raise ValueError(f"{slug}: abrupt contact correction")
        for h in (self.b.detect(m, refine=4), draped(self.b, m, slug)):
            bad = h[(self.b.kinds[h["pair"]] == "pair") & (h["gap"] < 0)]
            if len(bad):
                raise ValueError(f"{slug}: opposing surfaces overlap at frame {bad[0]['f']}")
        return m

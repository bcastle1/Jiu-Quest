"""Fit the four articulated hands against the dressed athletes in a paired take."""

import clarabel
import numpy as np
from gi_bends import ARMS, LEGS
from gi_contact import PAIRS, directions, unit
from pack_armbar import VERTEX
from scipy import sparse
from scipy.interpolate import CubicSpline, PchipInterpolator
from scipy.ndimage import gaussian_filter1d
from scipy.spatial.transform import Rotation

WRISTS = (8, 32, 73, 97)
CLOTH = {i for chain in ARMS + LEGS for i in chain[1:-1]}
ROT = 12.0
AXES = directions(53)
REVERSE = np.roll(np.arange(len(AXES)), len(AXES) // 2)
WIDTH = 12


def sections(v, t, groups):
    for i in np.unique(groups):
        yield v[np.unique(t[groups == i])]


def pieces(folder, neutral=None):
    def mesh(name):
        raw = (folder / (name + ".part")).read_bytes()
        n = int.from_bytes(raw[:4], "little")
        v = np.frombuffer(raw, VERTEX, count=n, offset=8)
        if neutral and name in neutral:
            v = neutral[name]
        t = np.frombuffer(raw, "<u4", offset=8 + VERTEX.itemsize * n).reshape(-1, 3)
        return v, t, v["position"][t].mean(1).T

    # Assign the entire triangle, including both sides of UV seams, to a
    # convex cell. A hand can curl around the cuff and along the lapel.
    v, t, (x, y, z) = mesh("body")
    hands = []
    for sign in (1, -1):
        mask = sign * x > 50
        region = np.searchsorted([64, 70, 75, 80, 84, 88], sign * x)
        region[(region >= 2) & (y > -35.5) & (z < 140)] = 7
        hands.append(list(sections(v, t[mask], region[mask])))
    core = []
    for side in (x > 0, x <= 0):
        mask = (z < 50) & side
        core.extend(sections(v, t[mask], ((y[mask] + 50) // 10) + (z[mask] > 8) * 5))
    core.append(v[np.unique(t[(z > 50) & (abs(x) <= 50)])])
    v, t, (x, y, z) = mesh("jacket")
    from scipy.sparse.csgraph import connected_components

    _, index = np.unique(np.rint(v["position"] * 1000), axis=0, return_inverse=True)
    edges = index.ravel()[t]
    graph = sparse.coo_matrix((np.ones(edges.size), (edges.ravel(), np.roll(edges, 1, axis=1).ravel())))
    _, labels = connected_components(graph, directed=False)
    groups = labels[edges[:, 0]]
    torso = ~np.isin(groups, np.unique(groups[abs(x) > 50]))
    core.extend(sections(v, t[torso], (z[torso] // 6)))
    for key in ("pants", "belt"):
        v, t, (x, y, z) = mesh(key)
        regions = (z // 8) + (x < 0) * 30 if key == "pants" else (z < 98) * 2 + (y > -20)
        core.extend(sections(v, t, regions))
    for prefix in ("patch-", "stripe-", "face-"):
        data = []
        for path in sorted(folder.glob(prefix + "*.part")):
            v, t, _ = mesh(path.stem)
            data.append(v[np.unique(t)])
        v = np.concatenate(data)
        if prefix == "face-":
            # The skull is rigid. Only its convex hull can meet a hand.
            from scipy.spatial import ConvexHull

            rigid = (v["weights"] * (v["joints"] == 54)).sum(1) > 0.999999
            keep = ConvexHull(v["position"][rigid]).vertices
            v = np.concatenate((v[rigid][keep], v[~rigid]))
        core.append(v)
    return core, hands


class Surface:
    def __init__(self, groups, chain=None, bind=None):
        self.ranges = []
        rows = []
        for group in groups:
            v = group[np.unique(group["position"], axis=0, return_index=True)[1]]
            start = sum(map(len, rows))
            rows.append(v)
            self.ranges.append(slice(start, start + len(v)))
        v = np.concatenate(rows)
        self.v = v
        self.ids = np.unique(v["joints"])
        p = np.column_stack((v["position"], np.ones(len(v), "f")))

        def weight(i):
            return ((v["joints"] == i) * v["weights"]).sum(1)

        self.coeff = sparse.csr_matrix(np.hstack([p * weight(i)[:, None] for i in self.ids]))
        if chain:
            fore = weight(chain[-1])
            b, c = bind[chain[0] + 1 : chain[0] + 3, 0]
            elbow = fore * (c - v["position"][:, 0]) / (c - b)
            self.blend = np.column_stack((np.zeros_like(fore), elbow, 1 - elbow))
            self.wrist = chain[0] + 2
            self.bind = np.r_[bind[self.wrist], 1]
            self.fore = fore

    def sample(self, pose):
        m = pose[:, self.ids].transpose(0, 2, 1, 3).reshape(len(pose) * 3, -1)
        return np.ascontiguousarray((self.coeff @ m.T).T.reshape(len(pose), 3, -1).transpose(0, 2, 1))


class Shape:
    def __init__(self, mesh, points, arm=None, pivot=None, axes=AXES):
        self.arm = arm
        self.pivot = pivot
        self.mesh = mesh
        self.points = points
        self.ranges = mesh.ranges
        self.support = np.empty((len(points), len(self.ranges), len(axes)), "f")
        self.refresh(points, axes=axes)

    def refresh(self, points, moving=None, axes=AXES):
        self.points = points
        for i, s in enumerate(self.ranges):
            if moving is not None and not moving[i]:
                continue
            size = s.stop - s.start if isinstance(s, slice) else len(s)
            step = max(1, 30000 // size)
            for start in range(0, len(points), step):
                f = slice(start, start + step)
                self.support[f, i] = (np.ascontiguousarray(points[f, s]) @ axes.T).max(1)

    def project(self, frames, group, axes):
        score = np.empty((len(frames), axes.shape[1]), "f")
        for i, s in enumerate(self.ranges):
            active = np.flatnonzero(group == i)
            if not len(active):
                continue
            ids = s if isinstance(s, np.ndarray) else np.arange(s.start, s.stop)
            stride = max(1, 120000 // len(ids))
            for start in range(0, len(active), stride):
                j = active[start : start + stride]
                p = self.points[frames[j, None], ids]
                score[j] = (axes[j] @ p.transpose(0, 2, 1)).max(2)
        return score

    def response(self, f, band, normal):
        if self.arm is None:
            return None
        indices = np.empty(len(f), int)
        for i, s in enumerate(self.ranges):
            j = np.flatnonzero(band == i)
            if len(j):
                ids = s if isinstance(s, np.ndarray) else np.arange(s.start, s.stop)
                projection = (self.points[f[j, None], ids] @ normal[j, :, None])[..., 0]
                indices[j] = ids[projection.argmin(1)]
        jac = np.zeros((len(f), 4, 3))
        jac[:, :3] = self.mesh.blend[indices, :, None] * normal[:, None, :]
        if self.pivot is not None:
            lever = self.points[f, indices] - self.pivot[f]
            jac[:, 3] = np.cross(lever, normal) * ((1 - self.mesh.fore[indices]) / ROT)[:, None]
        return self.arm, jac


def neighbors(a, b, margin):
    # The first separating axis rejects most of a take's distant body parts.
    lo = -a.support[:, :, REVERSE]
    hi = b.support
    test = lo[:, :, None, 0] - hi[:, None, :, 0] < margin
    for k in (8, 45, 53, 61, 98):
        test &= lo[:, :, None, k] - hi[:, None, :, k] < margin
    f, i, j = np.where(test)
    dist = lo[f, i] - hi[f, j]
    near = dist.max(1) < margin
    return f[near], i[near], j[near], dist[near]


def grasp(hand, targets, strength, pairs):
    # Keep the nearest gripping segment with its landmark during a hold.
    # Without this extra reach a palm can hover while only the wrist touches.
    n = len(strength)
    best = np.full(n, 7.0)
    choices = []
    for target in targets:
        f, i, j, dist = neighbors(hand, target, 6.0)
        gap = dist.max(1)
        score = gap + np.where(i < 4, 0.4, 0)
        good = (strength[f] > 0.15) & (i >= 2) & (gap > 1.35)
        np.minimum.at(best, f[i >= 2], score[i >= 2])
        choices.append((target, f, i, j, dist, score, good))
    for target, f, i, j, dist, score, good in choices:
        take = good & (score <= best[f] + 0.01)
        if take.any():
            pairs.append((hand, target, (f[take], i[take], j[take], dist[take]), True))


def outside(count, contacts, palm, height):
    # Select one coherent exit for a whole hand. Independent nearest points
    # can otherwise push opposite sides of a deeply buried palm together.
    cosine = AXES @ AXES.T
    depth = np.zeros((count, len(AXES)), "f")
    for f, _, _, dist in contacts:
        active = np.where(dist.max(1) < 0.04)[0]
        for start in range(0, len(active), 120):
            batch = active[start : start + 120]
            speed = (cosine[None] / np.maximum(0.05 - dist[batch, :, None], 0.01)).max(1)
            np.maximum.at(depth, f[batch], 1 / speed)
    cost = np.minimum(depth, 32.0) ** 2 * (1 + 0.36 * (palm @ AXES.T))
    if height is not None:
        cost += 20 * np.minimum(0.0, height[:, None] + 2.7 + depth * AXES[:, 2]) ** 2
    parents = np.empty_like(cost, dtype=int)
    w = np.minimum(depth, 9)
    for t in range(1, count):
        prev = cost[t - 1, None, :] + 6 * (1 - cosine) * w[t, :, None] * w[t - 1, None, :]
        parents[t] = prev.argmin(1)
        cost[t] += prev.min(1) - prev.min()
    path = np.empty(count, int)
    path[-1] = cost[-1].argmin()
    for t in range(count - 2, -1, -1):
        path[t] = parents[t + 1, path[t + 1]]
    return AXES[path] * depth[np.arange(count), path, None]


class Rows:
    def __init__(self):
        self.r, self.c, self.v, self.b = [], [], [], []
        self.weight = 1.0
        self.precise = False
        self.frames = None
        self.count = 0

    def add(self, frames, target, *terms):
        if self.frames is not None:
            frames = self.frames[frames]
            np.maximum.at(self.residual, frames, target)
        for term in terms:
            if term is None:
                continue
            arm, jac = term
            self.r.append(np.repeat(np.arange(len(frames)) + self.count, WIDTH))
            self.c.append(((frames[:, None] * 4 + arm) * WIDTH + np.arange(WIDTH)).ravel())
            self.v.append(jac.ravel() * self.weight)
        self.b.append(target * self.weight)
        self.count += len(frames)

    def system(self, size):
        matrix = sparse.csc_matrix(
            (np.concatenate(self.v), (np.concatenate(self.r), np.concatenate(self.c))),
            shape=(self.count, size),
        )
        matrix.eliminate_zeros()
        return matrix, np.concatenate(self.b)


def penalty(count):
    eye = sparse.eye(count, format="csr")
    v = eye[1:] - eye[:-1]
    a = v[1:] - v[:-1]
    time = eye + 13 * (v.T @ v) + 90 * (a.T @ a)
    weights = np.diag([9.0, 1.8, 1.0, 1.7])
    shift = np.diff(np.eye(4)[:3], axis=0)
    bend = sparse.kron(sparse.eye(count * 4), sparse.kron(shift.T @ shift, np.eye(3)))
    return (sparse.kron(time, sparse.kron(sparse.eye(4), np.kron(weights, np.eye(3)))) + 0.45 * bend).tocsc()


def solve(rows, grips, reach, delta, cost, step, pinned=True):
    lengths = Rows()
    current = reach + np.diff(delta[:, :, :3], axis=2)
    frame = np.arange(len(delta))
    for k in range(4):
        for j in range(2):
            axis = unit(current[:, k, j])
            error = np.linalg.norm(reach[:, k, j], axis=1) - np.linalg.norm(current[:, k, j], axis=1)
            jac = np.zeros((len(frame), 4, 3))
            jac[:, j], jac[:, j + 1] = -axis, axis
            lengths.add(frame, error, (k, jac))
            size = np.linalg.norm(current[:, k, j], axis=1)
            low, high = (20.4, 30.55) if j == 0 else (19.0, 30.0)
            rows.add(frame, low - size, (k, jac))
            rows.add(frame, size - high, (k, -jac))
        bounds = (5.0, 12.0, 20.0, 11.5) if pinned else (5.0, 11.0, 18.0, 10.5)
        for j, maximum in enumerate(bounds):
            size = np.linalg.norm(delta[:, k, j], axis=1)
            chosen = frame[size > maximum * 0.65]
            if len(chosen):
                jac = np.zeros((len(chosen), 4, 3))
                jac[:, j] = -unit(delta[chosen, k, j])
                rows.add(chosen, size[chosen] - maximum, (k, jac))
    relax = (1.0, 0.75, 0.5, 0.32, 0.2, 0.12, 0.06, 0.025, 0.0)[min(8, step)]
    length, b = lengths.system(delta.size)
    hessian = cost + 21 * (length.T @ length)
    gradient = relax * (cost @ delta.ravel()) - 21 * min(1, 3 * relax) * (length.T @ b)
    if grips.count and relax:
        g, t = grips.system(delta.size)
        hessian += 20 * relax * (g.T @ g)
        gradient -= 20 * relax * (g.T @ t)
    matrix, b = rows.system(delta.size)
    pressure = (10, 25, 65, 150, 350, 850, 2000, 4500)[min(step, 7)]
    q = sparse.block_diag((hessian, pressure * sparse.eye(rows.count)))
    c = sparse.hstack((-matrix, -sparse.eye(rows.count)), format="csc")
    settings = clarabel.DefaultSettings()
    settings.verbose = False
    if pinned:
        settings.max_threads = 1
        settings.direct_solve_method = "qdldl"
    settings.tol_gap_abs = settings.tol_gap_rel = settings.tol_feas = 1.0e-5
    result = clarabel.DefaultSolver(
        sparse.triu(q, format="csc"),
        np.r_[gradient, np.zeros(rows.count)],
        c,
        -b,
        [clarabel.NonnegativeConeT(rows.count)],
        settings,
    ).solve()
    if result.status not in (clarabel.SolverStatus.Solved, clarabel.SolverStatus.AlmostSolved):
        raise ValueError(f"Hand fit failed: {result.status}")
    update = np.asarray(result.x[: delta.size]).reshape(delta.shape)
    # Limit angular linearization error on the first approach to a grip.
    length = np.linalg.norm(update[:, :, 3], axis=-1, keepdims=True)
    update[:, :, 3] *= np.minimum(1.0, 4.5 / np.maximum(length, 0.01))
    return delta + update


def limits(a, b, near, rows, grips, guess=None, attract=False, clearance=0.105):
    f, i, j, dist = near
    if len(f) == 0:
        return 100.0
    gap = dist.max(1)
    best = dist.argmax(1)
    if guess is not None:
        sign = guess[f, a.arm].copy()
        if b.pivot is not None:
            sign -= guess[f, b.arm]
        best = (dist + sign @ AXES.T).argmax(1)
    normal = AXES[best].astype(float)
    d = dist[np.arange(len(f)), best]
    if (
        guess is None
        and a.pivot is not None
        and (b.pivot is None or rows.precise)
        and not a.opening
        and (rows.weight == 1 or rows.frames is not None)
    ):
        # Refine the supporting plane on the actual folded surface. A small
        # angular error alone can leave a fingertip hanging above a flat lapel.
        normal = normal.astype("f")
        tangent = np.cross(normal, np.eye(3, dtype="f")[abs(normal).argmin(1)])
        u = unit(tangent)
        v = np.cross(normal, u)
        for scale in (0.155, 0.082, 0.042, 0.021, 0.012) if rows.precise else (0.125, 0.052):
            search = unit(normal[:, None] + scale * np.stack((u, -u, v, -v), axis=1))
            candidate = -a.project(f, i, -search) - b.project(f, j, search)
            choice = candidate.argmax(1)
            value = candidate[np.arange(len(f)), choice]
            better = value > d
            normal[better] = search[better, choice[better]]
            d = np.maximum(d, value)
        gap = d
    # A deeply buried hand can meet dozens of adjacent bands at once.
    # Keep the nearest support per hand section during the initial move.
    if guess is not None or (rows.weight < 1 and rows.frames is None):
        group = f * len(a.ranges) + i
        min_gap = np.full(group.max() + 1, np.inf)
        np.minimum.at(min_gap, group, d)
        use = d <= min_gap[group] + 0.1
        f, i, j, normal, d = f[use], i[use], j[use], normal[use], d[use]
    left = a.response(f, i, normal)
    right = b.response(f, j, -normal)
    rows.add(f, clearance - d, left, right)
    if attract:
        match = np.where((i >= 2) & (gap >= -0.75) & (gap < 7.0))[0]
        if len(match):

            def pick(term):
                if term is not None:
                    k, jac = term
                    return k, jac[match]

            grips.add(f[match], clearance - d[match], pick(left), pick(right))
    return gap.min()


def surface_floor(a, rows, height):
    gap = 100.0
    for i, s in enumerate(a.ranges):
        z = a.points[:, s, 2].min(1)
        gap = min(gap, z.min())
        f = np.where(z < height + 1)[0]
        if len(f):
            up = np.tile([0.0, 0.0, 1.0], (len(f), 1))
            rows.add(f, height - z[f], a.response(f, np.full(len(f), i), up))
    return gap


class Grips:
    def __init__(self, rig, sleeves, folder, neutral=None):
        self.rig = rig
        from gi_fingers import Fingers

        self.fingers = Fingers(rig)
        self.sleeves = sleeves.sleeves
        # Use the same chest and jacket as the framing pass to choose a
        # consistent arm path. Fine lapel folds can change the closest side
        # of a deep contact. Resolve those folds after the path is stable.
        core, hands = pieces(folder, neutral)
        self.core = Surface(core)
        if neutral and "dressed-body" in neutral:
            self.dressed = Surface(pieces(folder, {"body": neutral["dressed-body"]})[0])
        else:
            self.dressed = self.core
        self.moving = [
            bool((np.isin(group["joints"], [5, 6, 29, 30]) & (group["weights"] > 0)).any()) for group in core
        ]
        self.dynamic = Surface([v for v, enabled in zip(core, self.moving) if enabled])
        self.mobile = np.concatenate(
            [np.arange(r.start, r.stop) for r, enabled in zip(self.core.ranges, self.moving) if enabled]
        )
        self.hands = []
        for k in range(2):
            sleeve = self.sleeves[k]
            bind = np.zeros((65, 3))
            bind[sleeve.root : sleeve.root + 3] = sleeve.pivots
            self.hands.append(Surface(hands[k], ARMS[k], bind))
            sleeve.ranges = sleeve.bands
        self.hands *= 2

    def hand_shapes(self, palette):
        hands = []
        for k, hand in enumerate(self.hands):
            pose = palette[:, 65 * (k // 2) :]
            wrist = pose[:, hand.wrist] @ hand.bind
            shape = Shape(hand, hand.sample(pose), k, wrist)
            if self.opening:
                base = shape.support[:82]
                center = (wrist[:82] @ AXES.T)[:, None]
                base[:] = np.maximum(base, 0.92 * base + 0.08 * center)
            shape.opening = self.opening
            hands.append(shape)
        return hands

    def sleeve_shapes(self, palette):
        return [Shape(s, s.sample(palette[:, 65 * (k // 2) :]), k) for k, s in enumerate(self.sleeves)]

    def apply(self, source, delta):
        pose = source.copy()
        for k, sleeve in enumerate(self.sleeves):
            actor = pose[:, (k // 2) * 65 :]
            sleeve.apply(actor, delta[:, k, :3])
            wrist = sleeve.root + 2
            pivot = actor[:, wrist] @ self.hands[k].bind
            turn = Rotation.from_rotvec(delta[:, k, 3] / ROT).as_matrix()
            ids = [i for i in range(wrist, wrist + 21) if i not in CLOTH]
            part = actor[:, ids].astype(float)
            part[:, :, :, 3] -= pivot[:, None, :]
            part = turn[:, None] @ part
            part[:, :, :, 3] += pivot[:, None, :]
            actor[:, ids] = part
        return pose

    def fit(self, palette, slug):
        # On these escapes the hands are trapped between a shoulder and
        # another surface. Give the elbow more travel and choose a way out
        # above the mat before bringing the two hands back together.
        opening = slug == "straight-armlock-mount"
        pinned = opening or slug in ("standing-headlock-defense", "headlock-escape-2", "guillotine-defense")
        weights = (
            (0.18, 0.32, 0.4, 0.42, 0.4, 0.3, 0.2, 0.1, 0.05, 0.025, 0.01, 0.003, 0.0)
            if pinned
            else (0.3, 0.46, 0.55, 0.6, 0.6, 0.5, 0.36, 0.22, 0.11, 0.05, 0.018, 0.003, 0.0)
        )
        self.opening = opening
        if opening:
            from technique_cuffs import fit_limb_pivots

            aligned = palette.copy()
            fit_limb_pivots(self.rig, aligned)
            forearms = [w - 1 for w in WRISTS]
            palette[:, forearms] = aligned[:, forearms]
        n = len(palette)
        core = []
        for a in (0, 1):
            pose = np.concatenate(
                (palette[:, a * 65 : a * 65 + 65], palette[:, 130 + 2 * a : 132 + 2 * a]), axis=1
            )
            core.append(Shape(self.core, self.core.sample(pose)))
        arms = self.sleeve_shapes(palette)
        hands = self.hand_shapes(palette)
        close = np.full((n, 4), 50.0)
        for k, hand in enumerate(hands):
            other = 1 - k // 2
            for b in (core[other], *arms[2 * other : 2 * other + 2]):
                f, i, _, dist = neighbors(hand, b, 4.0)
                q = i >= 2
                np.minimum.at(close[:, k], f[q], dist[q].max(1))
        grip = gaussian_filter1d(np.clip((3.0 - close) / 4.0, 0, 1), 2.0, axis=0, mode="nearest")
        current = self.fingers.angles(palette)[:, :, :4].sum(-1).mean(-1)
        close = np.clip((np.deg2rad(145) - current) * 0.42, 0, np.deg2rad(35)) * grip
        self.fingers.flex(palette, close - np.maximum(current - np.deg2rad(185), 0) * 0.8)
        self.fingers.space(palette)
        reach = np.stack([s.reach(palette[:, 65 * (k // 2) :]) for k, s in enumerate(self.sleeves)], axis=1)
        delta = np.zeros((n, 4, 4, 3))
        cost = penalty(n)
        trial = palette
        for step in range(18 if pinned else 16):
            rows, grips = Rows(), Rows()
            hands = self.hand_shapes(trial)
            if step:
                arms = self.sleeve_shapes(trial)
                for a, body in enumerate(core):
                    pose = np.concatenate(
                        (trial[:, a * 65 : a * 65 + 65], trial[:, 130 + 2 * a : 132 + 2 * a]), axis=1
                    )
                    body.points[:, self.mobile] = self.dynamic.sample(pose)
                    body.refresh(body.points, self.moving)
            pairs = []
            escape = np.zeros((n, 4, 3))
            own = 100.0
            gap = 100.0
            floor = 100.0
            for k, a in enumerate(hands):
                other = 1 - k // 2
                contacts = []
                for b in (
                    core[other],
                    *arms[2 * other : 2 * other + 2],
                    *hands[2 * other : 2 * other + 2],
                    core[k // 2],
                    arms[k ^ 1],
                    hands[k ^ 1],
                ):
                    opposing = b is core[other] or (b.arm is not None and b.arm // 2 == other)
                    near = neighbors(
                        a, b, 1.5 if opposing and step in range(1, 7) and b.pivot is None else 0.55
                    )
                    if opposing:
                        contacts.append(near)
                    if b.pivot is None or k < b.arm:
                        pairs.append((a, b, near, opposing))
                if step in range(2, 7):
                    grasp(a, (core[other], *arms[other * 2 : other * 2 + 2]), grip[:, k], pairs)
                if step == 0:
                    height = a.points[:, :, 2].min(1) if pinned else None
                    escape[:, k] = outside(n, contacts, self.fingers.palm(trial)[:, k], height)
                floor = min(floor, surface_floor(a, rows, -2.7), surface_floor(arms[k], rows, -2.42))
            for a, b, near, opposing in pairs:
                if not opposing:
                    rows.weight = weights[min(step, 12)]
                    if rows.weight:
                        own = min(own, limits(a, b, near, rows, grips, clearance=0.19))
                    rows.weight = 1.0
                else:
                    clearance = 0.245 if opening or b.pivot is not None else 0.12
                    gap = min(
                        gap,
                        limits(
                            a,
                            b,
                            near,
                            rows,
                            grips,
                            escape if step == 0 else None,
                            step in range(1, 7) and b.pivot is None,
                            clearance,
                        ),
                    )
            for i, j in PAIRS:
                a, b = arms[i], arms[j]
                gap = min(gap, limits(a, b, neighbors(a, b, 1.2), rows, grips, clearance=0.25))
            if gap > 0.025 and floor > -2.91 and step >= 5 and (own > 0 or step >= 8):
                break
            delta = solve(rows, grips, reach, delta, cost, step, pinned)
            trial = self.apply(palette, delta)
        if opening:
            # In the orbit player the hand exchange is interpolated between
            # samples. Carry the two wrists along the same side of the grip
            # through the transfer instead of reversing at frames 29 and 34.
            anchors = [26, 27, 28, 35, 36, 37]
            curve = CubicSpline(anchors, delta[anchors][:, [1, 2]], axis=0)
            delta[29:35, [1, 2]] = curve(np.arange(29, 35))
            trial = self.apply(palette, delta)
        palette[:] = trial
        self.finish(palette, opening)
        if opening:
            # Close around the cuff during the mounted hold, easing back
            # to the captured release as the lower wrist changes hands.
            frame = np.arange(44)

            def hold(start, attack, end):
                rise = np.clip((frame - start) / attack, 0, 1)
                fall = np.clip((end - frame) / 6, 0, 1)
                return ((rise**2 * (3 - 2 * rise)) * (fall**2 * (3 - 2 * fall)))[:, None]

            curl = np.zeros((len(frame), 4, 5))
            curl[:, 0] = hold(12, 7, 35) * [11, 16, 8, 6, 0]
            curl[:, 1] = hold(1, 6, 32) * [33, 34, 19, 0, 0]
            self.fingers.flex(palette[: len(frame)], np.radians(curl))

        self.transitions(palette, slug)

    def transitions(self, palette, slug):
        # Poses are authored at 24 Hz. During a roll the closest way out
        # can switch sides of a leg or belt within a frame. Lead the
        # wrist through the opening, then refit against both athletes.
        def lead(hand, frame, width, offset, elbow=0.0):
            delta = np.zeros((len(palette), 4, 4, 3))
            falloff = np.exp(-0.5 * ((np.arange(len(palette)) - frame) / width) ** 2)
            delta[:, hand, 2] = falloff[:, None] * offset
            delta[:, hand, 1] = delta[:, hand, 2] * elbow
            palette[:] = self.apply(palette, delta)

        if slug == "guillotine-choke":
            self.guide_guillotine(palette)
        elif slug == "guillotine-defense":
            self.finish(palette)
            lead(2, 177.6, 1.5, [8.0, -9.0, 13.0], 0.48)
            self.finish(palette[155:188], precise=True)
        elif slug == "trap-roll-escape":
            lead(1, 106, 1.2, [-4.0, 5.0, 2.0])
            self.finish(palette[98:113], precise=True)
        elif slug == "rear-naked-choke":
            self.finish(palette[101:121], precise=True)
        elif slug == "standing-headlock-defense":
            # Relax the fingers as the planted hand slides under the leg.
            release = np.zeros((len(palette), 4))
            release[:, 0] = np.radians(-22) * np.exp(-0.5 * ((np.arange(len(palette)) - 96) / 2.2) ** 2)
            self.fingers.flex(palette, release)

        # Recheck loaded wrists and brief lapel contacts with a tighter
        # angular search. Keep the adjacent frames in the temporal solve.
        windows = {
            "elevator-sweep": (61, 111),
            "guillotine-choke": (52, 79),
            "guillotine-defense": (171, 211),
            "straight-armlock-mount": (159, 196),
            "standing-headlock-defense": (85, 122),
            "hook-sweep": (53, 105),
            "purple-omoplata": (0, 169),
            "straight-armlock-guard": (70, 97),
            "triangle-choke": (0, 192),
            "elbow-escape-fish-hook": (68, 243),
            "hip-toss": (21, 44),
            "double-ankle-sweep": (11, 34),
            "trap-roll-punch-block": (93, 116),
        }
        if slug in windows:
            lo, hi = windows[slug]
            lapel = slug in ("hip-toss", "double-ankle-sweep", "trap-roll-punch-block")
            self.finish(palette[lo:hi], precise=True, posture=True, dressed=lapel)

    def guide_guillotine(self, palette):
        # Elbow, wrist, finger direction and palm normal in the lead chest frame.
        # Pass the right hand round the outside of the head before the fall.
        # The supporting left hand can then stay on the near side of the belt.
        paths = [
            (
                (43, 52),
                (47, 54, 61, 68, 77, 96),
                [
                    [31, -17, 125, 13, -3, 128, -5, 6, 3, -8, -4, 3],
                    [29, -17, 126, 12, -12, 125, -4, 6, 2, -5, 4, -5],
                    [29, -21, 128, 12, -16, 119, -5, 6, 2, -5, 4, -5],
                    [29, -27, 123, 12, -16, 115, -5, 6, 4, -5, 4, -5],
                    [30, -26, 121, 12, -14, 114, -6, 5, 4, -5, 4, -5],
                    [30, -25, 121, 12, -14, 114, -6, 5, 4, -5, 4, -5],
                ],
            ),
            (
                (34, 40),
                (35, 39, 43, 47, 54, 62, 69, 78, 96),
                [
                    [-41, -21, 125, -19, -12, 117, 8, 0, -2, 2, -8, 3],
                    [-42, -26, 126, -26, -12, 117, 8, -1, -2, 3, -8, 3],
                    [-43, -28, 128, -35, -12, 114, 8, -3, -2, 4, -6, 5],
                    [-43, -30, 130, -42, -15, 113, 7, -4, -1, 5, -4, 6],
                    [-43, -33, 131, -43, -19, 111, 6, -5, -1, 5, -4, 6],
                    [-44, -36, 131, -42, -27, 109, 7, -4, -2, 5, -4, 6],
                    [-44, -37, 132, -39, -26, 110, 7, -4, -2, 5, -4, 6],
                    [-44, -37, 132, -38, -23, 110, 7, -4, -2, 5, -4, 6],
                    [-44, -37, 132, -38, -23, 110, 7, -4, -2, 5, -4, 6],
                ],
            ),
        ]
        frame = np.linspace(0, 96, len(palette))
        chest = palette[:, 3, :, :3]
        delta = np.zeros((len(frame), 4, 4, 3))
        # Work in chest space with the same float32 pivots as the source
        # motion. A change in rounding here can change the contact solve.
        inverse = np.linalg.inv(chest).transpose(0, 2, 1)
        joints = {}
        for i in (1, 2):
            current = np.stack(
                [palette[:, arm.root + i] @ np.r_[arm.pivots[i].astype("f"), 1] for arm in self.sleeves[:2]],
                axis=1,
            )
            joints[i] = (current - palette[:, None, 3, :, 3]) @ inverse
        for k, ((start, end), keys, poses) in enumerate(paths):
            sleeve = self.sleeves[k]
            path = gaussian_filter1d(PchipInterpolator(keys, poses)(frame), 1.0, axis=0)
            for i in (1, 2):
                offset = path[:, 3 * i - 3 : 3 * i] - joints[i][:, k]
                delta[:, k, i] = (chest @ offset[:, :, None])[:, :, 0]
            finger = unit(path[:, 6:9]) * (1 - 2 * k)
            up = unit(np.cross(-unit(path[:, 9:]), finger))
            target = chest @ np.stack((finger, up, np.cross(finger, up)), axis=2)
            delta[:, k, 3] = (
                Rotation.from_matrix(
                    target @ palette[:, sleeve.root + 2, :, :3].transpose(0, 2, 1)
                ).as_rotvec()
                * ROT
            )
            mix = np.clip((frame - start) / (end - start), 0, 1)
            delta[:, k] *= (mix * mix * (3 - 2 * mix))[:, None, None]
        pose = self.apply(palette, delta)

        # Turn both sleeve segments and the three elbow rings with the bend.
        # A shear alone would flatten the sleeve when the forearm swings out.
        for sleeve in self.sleeves[:2]:
            angles = []
            for i in (0, 1):
                joint = sleeve.root + i
                offset = unit((sleeve.pivots[i + 1] - sleeve.pivots[i]).astype("f"))
                before = palette[:, joint, :, :3] @ offset
                after = pose[:, joint, :, :3] @ offset
                axis = np.cross(unit(before), unit(after))
                angle = np.arccos((unit(before) * unit(after)).sum(1).clip(-1, 1))
                angles.append(unit(axis) * angle[:, None])
                turn = Rotation.from_rotvec(angles[-1]).as_matrix()
                mat = turn @ palette[:, joint, :, :3]
                mat += (after - (turn @ before[:, :, None])[:, :, 0])[:, :, None] * offset
                q = pose[:, joint]
                q[:, :, 3] += (q[:, :, :3] - mat) @ sleeve.pivots[i]
                q[:, :, :3] = mat
            for t, joint in zip((0.25, 0.5, 0.75), sleeve.chain[1:-1]):
                turn = Rotation.from_rotvec(angles[0] * (1 - t) + angles[1] * t).as_matrix()
                mat = turn @ palette[:, joint, :, :3]
                q = pose[:, joint]
                q[:, :, 3] += (q[:, :, :3] - mat) @ sleeve.pivots[1]
                q[:, :, :3] = mat
        palette[:] = pose
        self.finish(palette)

    def wrist_limits(self, trial, rows, k):
        sign = 1 - 2 * (k % 2)
        end = WRISTS[k] - 1
        # Limit hand extension in the direction of the middle knuckle.
        forearm = trial[:, end, :, :3]
        elbow = self.sleeves[k].pivots[1]
        wrist = self.sleeves[k].pivots[2]
        reach_vector = forearm @ (wrist - elbow)
        axis = unit(reach_vector)
        palm = unit(trial[:, end + 1, :, :3] @ (self.fingers.pivot[k, 1, 0] - wrist))
        alignment = (axis * palm).sum(1)
        f = np.where(alignment < 0.24)[0]
        if len(f):
            jac = np.zeros((len(f), 4, 3))
            direction = palm[f] - axis[f] * alignment[f, None]
            jac[:, 2] = ROT * direction / np.linalg.norm(reach_vector[f], axis=1, keepdims=True)
            jac[:, 1] = -jac[:, 2]
            jac[:, 3] = np.cross(palm[f], axis[f])
            rows.add(f, ROT * (0.065 - alignment[f]), (k, jac))
        volume = np.linalg.det(forearm)
        f = np.where(volume < 0.53)[0]
        if len(f):
            jac = np.zeros((len(f), 4, 3))
            jac[:, 2] = np.cross(forearm[f, :, 1], forearm[f, :, 2]) * sign
            jac[:, 1] = -jac[:, 2]
            rows.add(f, abs(wrist[0] - elbow[0]) * (0.40 - volume[f]), (k, jac))

    def finish(self, palette, opening=False, *, precise=False, posture=False, dressed=False,
               fish_hook=False):
        """Check contacts after the last arm move, including the wearer's cuffs."""
        from scipy.ndimage import maximum_filter1d

        surface = self.dressed if dressed else self.core

        self.opening = opening
        n = len(palette)
        reach = np.stack([s.reach(palette[:, 65 * (k // 2) :]) for k, s in enumerate(self.sleeves)], axis=1)
        delta = np.zeros((n, 4, 4, 3))
        frames = np.arange(n)
        cost = penalty(n)
        source = palette.copy()
        for step in range(18 if precise else 14):
            trial = palette[frames]
            rows = Rows()
            rows.precise = precise
            rows.frames = frames
            rows.residual = np.zeros(n)
            if fish_hook:
                # Through the hip switch, keep the lead forearm behind the
                # partner's nape. Its midpoint follows both ends equally.
                f = np.flatnonzero((frames >= 150) & (frames <= 231))
                elbow = trial[f, 7, 1] @ np.r_[self.sleeves[0].pivots[1], 1.]
                wrist = trial[f, 8, 1] @ np.r_[self.sleeves[0].pivots[2], 1.]
                head = trial[f, 119, 1] @ [0., -34.4, 157., 1.]
                jac = np.zeros((len(f), 4, 3))
                jac[:, 1:3, 1] = -.5
                rows.add(f, .5 * (elbow + wrist) - head + 8.4, (0, jac))
            arms = self.sleeve_shapes(trial)
            hands = self.hand_shapes(trial)
            core = []
            for k in (0, 1):
                pose = np.concatenate(
                    (trial[:, 65 * k : 65 * k + 65], trial[:, 130 + 2 * k : 132 + 2 * k]), axis=1
                )
                core.append(Shape(surface, surface.sample(pose)))
            for k, hand in enumerate(hands):
                surface_floor(hand, rows, -2.78)
                surface_floor(arms[k], rows, -2.50)
                # Inverse projection on the forearm maps the rolled hem to
                # a plane 5 cm behind the wrist, even on a sheared sleeve.
                sign = 1 - 2 * (k % 2)
                end = WRISTS[k] - 1
                if posture:
                    self.wrist_limits(trial, rows, k)
                normal = np.linalg.inv(trial[:, end, :, :3])[:, 0] * sign
                ids = np.where(self.hands[k].v["position"][:, 0] * sign > 70)[0]
                lever = hand.points[:, ids] - hand.pivot[:, None]
                depth = (lever @ normal[:, :, None])[..., 0]
                low = depth.min(1)
                f = np.flatnonzero(low < -3.7)
                if len(f):
                    jac = np.zeros((len(f), 4, 3))
                    jac[:, 1] = low[f, None] * normal[f] / 24.35
                    jac[:, 2] = -jac[:, 1]
                    jac[:, 3] = np.cross(lever[f, depth[f].argmin(1)], normal[f]) / ROT
                    rows.add(f, -4.62 - low[f], (k, jac))
            for i, j in PAIRS:
                a, b = arms[i], arms[j]
                limits(a, b, neighbors(a, b, 0.65), rows, None, clearance=0.04 if precise else 0.125)
            for k, a in enumerate(hands):
                other = 1 - k // 2
                for b in [core[other], *arms[other * 2 : other * 2 + 2], *hands[other * 2 : other * 2 + 2]]:
                    if b.pivot is None or k < b.arm:
                        limits(
                            a,
                            b,
                            neighbors(a, b, 0.65),
                            rows,
                            None,
                            clearance=0.17 if opening else (0.027 if precise else 0.095),
                        )
            main = rows.residual.copy()
            rows.residual[:] = 0
            rows.weight = (
                (1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.75, 0.55, 0.35, 0.2, 0.095, 0.06, 0.03, 0.01, 0.0)[
                    min(step, 16)
                ]
                if precise
                else (0.72, 0.78, 0.82, 0.78, 0.72, 0.58, 0.32, 0.15, 0.06, 0.02, 0.01, 0.003, 0.0)[
                    min(step, 12)
                ]
            )
            if rows.weight:
                for k, a in enumerate(hands):
                    for b in [core[k // 2], arms[k ^ 1], hands[k ^ 1]]:
                        if b.pivot is not None and k > b.arm:
                            continue
                        f, i, j, d = neighbors(a, b, 0.65)
                        selected = i > 0
                        limits(
                            a,
                            b,
                            (f[selected], i[selected], j[selected], d[selected]),
                            rows,
                            None,
                            clearance=0.028 if precise else 0.09,
                        )
            own = rows.residual
            tolerance = 0.02 if precise else 0.07
            if main.max() < tolerance and (own.max() < tolerance or step >= (14 if precise else 10)):
                return
            rows.frames = None
            rows.weight = 1.0
            delta = solve(rows, Rows(), reach, delta, cost, min(8, step + 3))
            palette[:] = self.apply(source, delta)
            active = (main > 0.043) | (own > 0.05) | (np.linalg.norm(delta, axis=3).max((1, 2)) > 0.05)
            # A small correction near the face can exceed the precise stop
            # tolerance without reaching the broad activation thresholds.
            # Keep those contacts in the next pass instead of an empty pose.
            if not active.any():
                active = (main >= tolerance) | (own >= tolerance)
            frames = np.where(maximum_filter1d(active, 17))[0]
        raise ValueError(f"Unresolved grip at frame {main.argmax()}: {main.max():.3f} cm")

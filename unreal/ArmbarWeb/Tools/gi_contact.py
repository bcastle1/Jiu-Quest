"""Resolve opposing gi sleeves when baking the paired 24 fps study tracks.

Work in Unreal centimetres. Fit all four arms together, with one displacement
per shoulder, elbow and wrist. The standard palette then carries the result
to the film, inline player, opening model and full Unreal viewer.
"""
from itertools import product

import clarabel
import numpy as np
from scipy import sparse
from scipy.ndimage import gaussian_filter1d

from gi_bends import ARMS, LEGS
from library_motion import unit
from pack_armbar import AXES


CLOTH_SLOTS = {slot for chain in ARMS + LEGS for slot in chain[1:-1]}
PAIRS = tuple(product((0, 1), (2, 3)))
BANDS = (0, 12, 19, 27, 34, 41, 47, 53, 59, 66)
CLEARANCE = .32  # cm between the two fabric surfaces at the target pose
FLOOR = -2.4  # mat is at -3


def directions(n):
    """Nearly uniform sample of separating axes, ordered in opposite pairs."""
    t = (np.arange(n) + .5) * (np.pi * (3 - np.sqrt(5)))
    z = (np.arange(n) + .5) / n
    r = np.sqrt(1 - z*z)
    half = np.column_stack((np.cos(t)*r, np.sin(t)*r, z))
    return np.vstack((half, -half)).astype('f')


def panels(jacket, faces):
    # Weld the duplicated UV seams to distinguish sleeves from lapels and body.
    _, index = np.unique(np.rint(jacket["position"] * 1000), axis=0, return_inverse=True)
    index = index.ravel()
    edges = index[faces.reshape(-1, 3)]
    graph = sparse.coo_matrix((np.ones(edges.size), (edges.ravel(), np.roll(edges, 1, axis=1).ravel())))
    _, component = sparse.csgraph.connected_components(graph, directed=False)
    groups = component[index]
    for sign in (1, -1):
        x = sign * jacket["position"][:, 0]
        mask = np.isin(groups, np.unique(groups[x > 50]))
        if np.any(x[mask] < 0):
            raise ValueError("Expected a separate panel for each sleeve")
        yield jacket[mask]


class Sleeve:
    def __init__(self, vertices, chain, bind):
        self.chain = chain
        self.root = chain[0]
        self.pivots = bind[self.root:self.root+3]
        x = vertices["position"][:, 0]
        a, b, c = self.pivots[:, 0]

        def weight(ids):
            return (np.isin(vertices["joints"], ids) * vertices["weights"]).sum(1)

        # Skinning is linear in the three offsets. Reuse these same coefficients
        # when looking up the supporting point on each side of a contact plane.
        shoulder = weight(chain[0]) * ((b - x) / (b - a))
        wrist = weight(chain[-1]) * ((x - b) / (c - b))
        elbow = weight(chain) - shoulder - wrist
        self.blend = np.column_stack((shoulder + weight(chain[0]-1), elbow, wrist)).astype('f')
        self.ids = np.unique(vertices["joints"])
        p = np.column_stack((vertices["position"], np.ones(len(vertices))))
        self.coeff = np.hstack([p * weight(i)[:, None] for i in self.ids]).astype('f')

        # Overlap adjacent bands by the longest triangle's axial span. Each
        # triangle, including the inside of the lining, lies in a single band.
        self.bands = [np.flatnonzero((abs(x) >= lo) & (abs(x) < hi + 1.51))
                      for lo, hi in zip(BANDS, BANDS[1:])]

    def sample(self, actor):
        matrices = actor[:, self.ids].transpose(0, 2, 1, 3).reshape(len(actor), 3, -1)
        return (matrices @ self.coeff.T).transpose(0, 2, 1).copy()

    def reach(self, actor):
        joints = actor[:, self.root:self.root+3]
        pivots = np.column_stack((self.pivots, np.ones(3)))
        return np.diff((joints @ pivots[:, :, None])[..., 0], axis=1)

    def support(self, p, axes):
        return np.stack([(np.ascontiguousarray(p[:, ids]) @ axes.T).max(1)
                         for ids in self.bands], axis=1)

    def response(self, points, frame, band, normal):
        weights = np.empty((len(frame), 3))
        for i, ids in enumerate(self.bands):
            at = np.flatnonzero(band == i)
            if len(at):
                corners = points[frame[at, None], ids]
                projection = (corners @ normal[at, :, None])[..., 0]
                weights[at] = self.blend[ids[projection.argmin(1)]]
        return weights[:, :, None] * normal[:, None, :]

    def compress(self, actor, overlap):
        # Ease in radial fabric compression only as the sleeves meet. Keep the
        # bone axis, wrist pivot and existing elbow and mat controls intact.
        for i, bands, limit in ((0, slice(0, 5), .195), (1, slice(5, 9), .13)):
            pressure = np.clip(overlap[:, bands].max(1) / 6, 0, 1)
            scale = gaussian_filter1d(pressure, 2.5, mode="nearest") * limit
            root, tip = self.pivots[i:i+2]
            axis = unit(tip - root)
            bone = actor[:, self.root + i]
            bias = (bone[:, :, :3] @ (np.eye(3) - np.outer(axis, axis))) * scale[:, None, None]
            bone[:, :, :3] -= bias
            bone[:, :, 3] += bias @ root

    def apply(self, actor, delta):
        # Interpolate along the rest X axis so both adjacent matrices agree
        # on their shared pivot. Translate each palm and all its digits as a
        # rigid unit, excluding the end markers used by both garments.
        actor[:, self.root - 1, :, 3] += delta[:, 0]
        for i in (0, 1):
            a, b = self.pivots[i:i+2, 0]
            slope = (delta[:, i+1] - delta[:, i]) / (b - a)
            joint = actor[:, self.root + i]
            joint[:, :, 0] += slope
            joint[:, :, 3] += delta[:, i] - a * slope
        helpers = self.chain[1:-1]
        hand = [i for i in range(self.root+2, self.root+23) if i not in CLOTH_SLOTS]
        actor[:, :, :, 3][:, hand] += delta[:, 2, None, :]
        actor[:, :, :, 3][:, helpers] += delta[:, 1, None, :]


def escape(gaps, axes):
    """Choose a common side for each crossing, including deeply interlocked arms."""
    count, _, _, n = gaps.shape
    cosine = axes @ axes.T
    distance = np.zeros((count, n), 'f')
    frames, left, right = np.where(gaps.max(3) < 0)
    # Ray vs. the intersection of the support half-spaces. A buried shoulder
    # moves less per unit offset because the chest also influences its skin.
    mobility = np.array([.32, .58, .85, 1., 1., 1., 1., 1., 1.])
    for start in range(0, len(frames), 128):
        batch = slice(start, start+128)
        f, i, j = frames[batch], left[batch], right[batch]
        gap = gaps[f, i, j] * 2 / (mobility[i] + mobility[j])[:, None]
        speed = (cosine[None] / np.maximum(-gap[:, :, None], .01)).max(1)
        np.maximum.at(distance, f, 1 / speed)

    # Dynamic programming prevents a fast twist swapping sides from one frame
    # to the next. A break in contact lets the next hold choose its own side.
    cost = np.minimum(distance, 28.)**2
    parents = np.zeros_like(cost, dtype=int)
    strength = np.minimum(7, distance)
    for t in range(1, count):
        penalty = 6 * (1 - cosine) * strength[t, :, None] * strength[t-1, None, :]
        transition = cost[t-1, None, :] + penalty
        parents[t] = transition.argmin(1)
        cost[t] += transition.min(1) - transition.min()
    choice = np.empty(count, int)
    choice[-1] = cost[-1].argmin()
    for t in range(count-2, -1, -1):
        choice[t] = parents[t+1, choice[t+1]]
    return cosine[choice] * distance[np.arange(count), choice, None]


def penalty(frames):
    # Penalize the correction's velocity and acceleration across the full take.
    eye = sparse.eye(frames, format="csr")
    speed = eye[1:] - eye[:-1]
    acceleration = speed[1:] - speed[:-1]
    time = eye + 12*(speed.T @ speed) + 100*(acceleration.T @ acceleration)
    # Favor moving the elbow over sliding a grip or lifting a shoulder.
    position = sparse.diags(np.tile(np.repeat([2.5, 1., 2.2], 3), 4))
    links = np.array([[1, -1, 0], [-1, 2, -1], [0, -1, 1]])
    bend = sparse.kron(sparse.eye(4*frames), sparse.kron(links, sparse.eye(3)))
    return (sparse.kron(time, position) + 1.4*bend).tocsc()


class Constraints:
    """Linearized separation along each active plane, in centimetres."""
    def __init__(self):
        self.rows, self.columns, self.values, self.targets = [], [], [], []
        self.count = 0

    def add(self, frames, target, *arms):
        for arm, response in arms:
            # Four arms, three joints per arm, three coordinates per joint.
            self.rows.append(np.repeat(np.arange(len(frames)) + self.count, 9))
            self.columns.append((frames[:, None]*36 + arm*9 + np.arange(9)).ravel())
            self.values.append(response.ravel())
        self.targets.append(target)
        self.count += len(frames)

    def solve(self, delta, reach, cost, step):
        if not self.count:
            return delta
        # The first-order change in segment length is the relative movement
        # of its endpoints projected along the segment's current direction.
        actual = reach + np.diff(delta, axis=2)
        error = (np.linalg.norm(actual, axis=3) - np.linalg.norm(reach, axis=3)).ravel()
        norm = unit(actual).reshape(-1, 2, 3)
        block = np.zeros((len(norm), 2, 3, 3))
        block[:, 0, 0], block[:, 0, 1] = -norm[:, 0], norm[:, 0]
        block[:, 1, 1], block[:, 1, 2] = -norm[:, 1], norm[:, 1]
        lengths = sparse.bsr_matrix((block.reshape(-1, 2, 9), np.arange(len(norm)),
                                     np.arange(len(norm)+1)), shape=(len(error), delta.size)).tocsc()

        # Refine the support planes after each solve. Early iterations
        # prioritize the recorded pose, later iterations finish the clearance.
        relax = (1., .7, .45, .32, .19, .1, .06, 0.)[min(step, 7)]
        pressure = (9, 24, 65, 155, 320, 680, 1600)[min(step, 6)]
        hessian = cost + 22 * (lengths.T @ lengths)
        gradient = relax * (cost @ delta.ravel()) + 22 * max(0, 1-step/7) * (lengths.T @ error)
        contact = sparse.csc_matrix((np.concatenate(self.values),
                                     (np.concatenate(self.rows), np.concatenate(self.columns))),
                                    shape=(self.count, delta.size))
        # Finite compliance allows conflicting contact normals to resolve
        # over several iterations without a jump to the opposite side.
        slack = sparse.eye(self.count)
        quadratic = sparse.block_diag((hessian, pressure*slack))
        matrix = sparse.hstack((-contact, -slack), format="csc")
        settings = clarabel.DefaultSettings()
        settings.verbose = False
        settings.tol_gap_abs = settings.tol_gap_rel = settings.tol_feas = 1.e-5
        result = clarabel.DefaultSolver(
            sparse.triu(quadratic, format="csc"), np.r_[gradient, np.zeros(self.count)],
            matrix, -np.concatenate(self.targets), [clarabel.NonnegativeConeT(self.count)], settings
        ).solve()
        if result.status not in (clarabel.SolverStatus.Solved, clarabel.SolverStatus.AlmostSolved):
            raise ValueError(f"Sleeve fit failed: {result.status}")
        return delta + np.asarray(result.x[:delta.size]).reshape(delta.shape)


def planes(sleeves, positions, axes):
    support = [s.support(p, axes) for s, p in zip(sleeves, positions)]
    for a, b in PAIRS:
        # min(A dot n) - max(B dot n) over every combination of bands
        yield a, b, -np.roll(support[a], len(axes)//2, axis=2)[:, :, None, :] - support[b][:, None, :, :]


def constraints(sleeves, positions, axes, step):
    active = Constraints()
    gap, floor = np.inf, np.inf
    for a, b, gaps in planes(sleeves, positions, axes):
        separation = gaps.max(3)
        gap = min(gap, separation.min())
        f, i, j = np.where(separation < (.75 if step == 0 else 1.5))
        if not len(f):
            continue
        distances = gaps[f, i, j]
        preference = escape(gaps, axes)[f] if step == 0 else 0
        best = (distances + preference).argmax(1)
        normal = axes[best]
        active.add(f, CLEARANCE - distances[np.arange(len(f)), best],
                   (a, sleeves[a].response(positions[a], f, i, normal)),
                   (b, sleeves[b].response(positions[b], f, j, -normal)))
    for k, (sleeve, p) in enumerate(zip(sleeves, positions)):
        for ids in sleeve.bands:
            low = ids[p[:, ids, 2].argmin(1)]
            z = p[np.arange(len(low)), low, 2]
            floor = min(floor, z.min())
            f = np.flatnonzero(z < 0)
            if len(f):
                active.add(f, FLOOR-z[f], (k, sleeve.blend[low[f], :, None] * [0., 0., 1.]))
    return active, gap, floor


class PairedSleeves:
    def __init__(self, rig, jacket, triangles):
        inverse = rig.array(rig.doc["skins"][0]["inverseBindMatrices"])
        rest = np.linalg.inv(inverse.reshape(-1, 4, 4).transpose(0, 2, 1))
        bind = (rest[:, AXES, 3] * 100).astype(float)
        self.sleeves = [Sleeve(v, chain, bind) for v, chain in zip(panels(jacket, triangles), ARMS)] * 2

    def fit(self, palette):
        arms = [palette[:, :65]] * 2 + [palette[:, 65:130]] * 2
        sleeves = self.sleeves
        posed = [s.sample(actor) for s, actor in zip(sleeves, arms)]
        overlap = np.zeros((len(palette), 4, len(BANDS)-1))
        for a, b, gaps in planes(sleeves, posed, directions(35)):
            depth = -gaps.max(3)
            overlap[:, a] = np.maximum(overlap[:, a], depth.max(2))
            overlap[:, b] = np.maximum(overlap[:, b], depth.max(1))
        if not overlap.any():
            return
        for k, (sleeve, actor) in enumerate(zip(sleeves, arms)):
            sleeve.compress(actor, overlap[:, k])
        posed = [s.sample(actor) for s, actor in zip(sleeves, arms)]
        reach = np.stack([s.reach(actor) for s, actor in zip(sleeves, arms)], axis=1)
        delta = np.zeros((len(palette), 4, 3, 3))
        cost = penalty(len(palette))
        axes = directions(66)
        for step in range(12):
            points = [p + s.blend @ delta[:, k].astype('f') for k, (s, p) in enumerate(zip(sleeves, posed))]
            active, gap, floor = constraints(sleeves, points, axes, step)
            if (step >= 4 or gap > 1) and gap > .045 and floor > -2.55:
                for k, (sleeve, actor) in enumerate(zip(sleeves, arms)):
                    sleeve.apply(actor, delta[:, k])
                return
            delta = active.solve(delta, reach, cost, step)
        raise ValueError(f"Unresolved gi contact (gap {gap:.3f} cm, lowest point {floor:.3f} cm)")

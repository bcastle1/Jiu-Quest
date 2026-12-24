"""Support the Fish Hook transfer with the white right leg and blue left leg."""

import gi_self_contact as sc
import numpy as np
import technique_contacts as tc
from guard_contacts import _ankles
from scipy import sparse


def fit_sweep_support(paired, src, ref, wardrobe):
    """Fit both supporting shins without moving the hook or either torso.

    The reference is the RotoEdge palette with cloth pivots applied. Distances
    are Unreal centimetres. Frames use the original zero-based, 24 Hz timeline.
    """
    slug = "elbow-escape-fish-hook"
    b = sc._sections(paired.b, slug, legs=True)
    frame = np.arange(100, 206)
    work = src[frame].copy()
    n = len(frame)
    t = np.arange(n)
    w = tc.ease(frame, 100, 112) * tc.ease(frame, 205, 192)
    cols = 9
    width = cols * 2
    legs = []
    contact_weights = []
    rings = []
    sections = []
    vertices, triangles = tc.mesh(wardrobe, "pants")
    x, _, z = vertices["position"].T
    # Each leg has controls for its knee, ankle, upper leg and the two
    # transverse axes of the thigh, calf and kneecap. Keep the hip fixed.
    basis = np.zeros((134, 4, 2 * tc.N))
    for actor, side in enumerate((-1, 1)):
        hip = np.array([side * 11.43051, -36.3, 94.12, 1.0])
        knee = np.array([side * 11.43051, -36.31, 51.2368, 1.0])
        ankle = np.array([side * 11.43051, -41.45003, 5.64683, 1.0])
        shift = actor * 65
        o = actor * cols
        first, *bend, last = np.asarray(tc.LEGS[1 - actor]) + shift
        basis[first, 2, o + 2] = 1 / (knee[2] - hip[2])
        basis[first, 3, o + 2] = -hip[2] * basis[first, 2, o + 2]
        basis[bend, 3, o] = 1.0
        basis[last, 2, o] = 1 / (knee[2] - ankle[2])
        basis[last, 3, o] = -ankle[2] * basis[last, 2, o]
        basis[last, 2, o + 1] = -basis[last, 2, o]
        basis[last, 3, o + 1] = 1 - basis[last, 3, o]
        basis[last + 1 : last + 3, 3, o + 1] = 1.0
        for j, v, p in [(first, 3, knee), (last, 5, ankle)]:
            for k in range(2):
                basis[j, k, o + v + k] = 0.1
                basis[j, 3, o + v + k] = -0.1 * p[k]
        for k in range(2):
            basis[bend, k, o + 7 + k] = 0.1
            basis[bend, 3, o + 7 + k] = -0.1 * knee[k]

        def weights(v, shift=shift):
            return np.einsum(
                "vjkq,vk,vj->vq",
                basis[np.where(v["joints"] < 65, v["joints"] + shift, 130)],
                np.c_[v["position"], np.ones(len(v))],
                v["weights"],
            )

        # The white knee posts on the mat for four frames after the slide.
        if not actor:
            centers = vertices["position"][triangles].mean(1)
            g = (centers[:, 0] < 0) & (centers[:, 2] > 38) & (centers[:, 2] < 65)
            patch = vertices[np.unique(triangles[g])]
            surface = tc.skin(patch)
            patch_weights = weights(patch)
            keep_mat = np.flatnonzero((frame >= 188) & (frame <= 191))
            ref_low = tc.posed(surface, ref[frame[keep_mat], :65])[:, :, 2].min(0)
        bands = []
        for z0, j, limit in [(32, last, 14.06), (59, first, 17.06), (73, first, 19.06)]:
            band = vertices[(side * x > 0) & (z >= z0) & (z < z0 + 4)]
            bands.append((tc.skin(band), weights(band), j, limit))
        band = vertices[(x * side > 0) & (abs(z - 51.2368) < 1.81)]
        wt = weights(band)
        wt[:, o] -= 1.0
        radius = np.linalg.norm(band["position"] - knee[:3], axis=1)
        ratio = np.where(band["position"][:, 1] > -32.81, 0.905, 0.575)
        for z0 in [30, 40, 60, 66, 72] if not actor else [66]:
            section = vertices[(x * side > 0) & (abs(z - z0) < 2.5)]
            p = section["position"]
            shape = np.linalg.svd(p - p.mean(0), compute_uv=False)
            sections.append((shift, tc.skin(section), weights(section), shape[:2]))
        rings.append((tc.skin(band), wt, radius, ratio))
        legs.append((actor, first, last, shift, o, hip, knee, ankle, bands, bend[1]))
        contact_weights.append(weights(b.v[: b.nv]))

    # A contact against the mat has vertex index -1, with zero displacement.
    allw = np.vstack(contact_weights + [np.zeros((1, 2 * tc.N))])
    choose = np.r_[
        b.idx["body"][6:12],
        b.idx["leg"][13:],
        b.idx["coat"][:8],
        b.count + np.r_[b.idx["body"][:6], b.idx["leg"][:13], b.idx["coat"][:8]],
    ]
    use = np.isin(b.pairs, choose).any(1)
    b.actions = [b.actions[i] for i in np.flatnonzero(use)]
    for k in ["pairs", "margins", "kinds", "panel", "hand"]:
        setattr(b, k, getattr(b, k)[use])
    b.margins[:] = 1.0
    # Maintain existing contact margins on the dressed pair.
    target = np.full((n, len(b.actions)), 0.13)
    target[:, b.kinds == "mat"] = -2.45
    target[:, b.hand] = 0.42
    h = b.detect(work, refine=4)
    np.minimum.at(target, (h["f"], h["pair"]), h["gap"] - 0.001)

    # Penalize acceleration and blend into the unchanged entry and exit frames.
    identity = sparse.eye(n, format="csr")
    vel = identity[1:] - identity[:-1]
    acc = vel[1:] - vel[:-1]
    reg = np.diag(np.repeat([0.3, 0.6, 0.1, 6, 6, 8, 8, 11, 11] * 2, 3))
    for i in range(3):
        for o in [0, 3 * cols]:
            a = np.eye(width * 3)[i + o] - np.eye(width * 3)[6 + i + o]
            reg += 2.0 * np.outer(a, a)
    cost = sparse.kron(identity, reg) + sparse.kron(
        75 * vel.T @ vel + 1490 * acc.T @ acc + sparse.diags(1e6 * (1 - w) ** 16), sparse.eye(width * 3)
    )
    link = sparse.kron(identity, sparse.eye(tc.D, width * 3), format="csc")
    X = np.zeros(n * width * 3)

    def ctl(index):
        d = np.zeros((n, 2 * tc.N))
        d[:, index] = 1
        return d

    def norm(v):
        return np.maximum(0.001, np.linalg.norm(v, axis=1))

    def deform(offset):
        m = work.copy()
        m[:, :130] += np.einsum("jkq,fqi->fjik", basis[:130, :, :width], offset, optimize=True)
        return m

    for step in range(21):
        offset = X.reshape(n, width, 3)
        m = deform(offset)
        h = b.detect(m, refine=4)
        jac = allw[h["a"]] - allw[h["b"]]
        f = h["f"]
        gap = target[f, h["pair"]] - h["gap"]
        keep = (np.max(abs(jac), axis=1) > 1.0e-5) & (gap > -0.8)
        rows, loss = sc._Rows(link), sc._Rows(link)
        rows.add(f[keep], jac[keep], h["n"][keep], gap[keep], 3)

        for actor, first, last, shift, o, hip, knee, ankle, bands, knee_joint in legs:
            hp = m[:, first] @ hip
            kp = m[:, last] @ knee
            ap = m[:, last + 1] @ ankle
            h0 = ref[frame, first] @ hip
            k0 = ref[frame, last] @ knee
            a0 = ref[frame, last + 1] @ ankle
            # Follow the midpoint as well as the direction of the shin. Either
            # endpoint alone allows the other foot to swing past the partner.
            for err, c, weight in [
                ((k0 + a0 - kp - ap) / 2, (ctl(o) + ctl(o + 1)) / 2, [17.0, 17.0, 19.0]),
                (k0 - kp, ctl(o), [6.0, 6.0, 11.0]),
                (a0 - ap, ctl(o + 1), [2.0, 2.0, 3.0]),
                (k0 - a0 - kp + ap, ctl(o) - ctl(o + 1), [3.5, 3.5, 6.0]),
            ]:
                for ix in range(3):
                    loss.add(t, c, np.eye(3)[ix : ix + 1], err[:, ix], weight[ix] * w)
            for sign in (-1, 1):
                rows.add(t, ctl(o + 1), np.array([[0, 0, sign]]), -0.1 - sign * offset[:, o + 1, 2], 2.0)
                if actor:
                    rows.add(
                        t,
                        ctl(o),
                        np.array([[0, 0, sign]]),
                        -(0.65 if sign < 0 else 1.8) - sign * offset[:, o, 2],
                        2.0,
                    )
            for k in range(3, cols):
                d = offset[:, o + k]
                length = norm(d)
                rows.add(t, ctl(o + k), -d / length[:, None], length - 4.2, 1.0)
            a = offset[:, o] - offset[:, o + 2]
            length = norm(a)
            rows.add(t, ctl(o) - ctl(o + 2), -a / length[:, None], length - 5.8, 1.0)

            # Keep enough fabric around each moving knee, including its folds.
            for v, wt, j, limit in bands:
                p = tc.posed(v, m[:, shift : shift + 65]).transpose(1, 0, 2)
                axis = m[:, j, :, 1].astype(float)
                axis /= norm(axis)[:, None]
                lateral = (p * axis[:, None]).sum(2)
                c = wt[lateral.argmax(1)] - wt[lateral.argmin(1)]
                rows.add(t, c, axis, limit - np.ptp(lateral, axis=1), 3.0)
            ring, wt, radius, ratio = rings[actor]
            delta = tc.posed(ring, m[:, shift : shift + 65]) - (m[:, knee_joint] @ knee)[None]
            length = np.linalg.norm(delta, axis=2)
            for direction, threshold in ((1, ratio), (-1, np.full_like(radius, 1.243))):
                violation = direction * (radius[:, None] * threshold[:, None] - length)
                ix, f0 = np.nonzero(violation > -0.15)
                if len(ix):
                    rows.add(
                        f0,
                        wt[ix],
                        direction * delta[ix, f0] / np.maximum(0.01, length[ix, f0, None]),
                        violation[ix, f0],
                        4.0,
                    )

            # Preserve the dressed lower leg length as the seated hip pivots.
            for v, refv, dw, weight, minimum in [
                (kp - hp, k0 - h0, ctl(o), 1.5, None),
                (ap - kp, a0 - k0, ctl(o + 1) - ctl(o), 7.0, 39.6),
                (ap - hp, a0 - h0, ctl(o + 1), 1.75, None),
            ]:
                length = norm(v)
                desired = norm(refv)
                if not actor and minimum is not None:
                    rows.add(t, dw, v / length[:, None], minimum - length, 1.8)
                loss.add(t, dw, v / length[:, None], desired - length, w * weight)

        # Constrain both axes of each cross-section as cloth turns. Bounding
        # depth alone permits a sideways collapse under the other leg.
        for shift, band, wt, rest in sections:
            p = tc.posed(band, m[:, shift : shift + 65]).transpose(1, 0, 2)
            u, r, v = np.linalg.svd(p - p.mean(1, keepdims=True), full_matrices=False)
            for k, limit in enumerate((0.90, 0.735)):
                gap = limit * rest[k] - r[:, k]
                ix = gap > -0.7
                if ix.any():
                    pred = u[ix, :, k] @ wt
                    rows.add(t[ix], pred, v[ix, k], gap[ix], 2.0)

        pressed = tc.posed(surface, m[keep_mat, :65])[:, :, 2]
        rows.add(
            keep_mat,
            patch_weights[pressed.argmin(0)],
            np.array([[0, 0, -1]]),
            pressed.min(0) - ref_low - 1.8,
            5.0,
        )
        change = tc.advance(cost, X, rows, loss, min(step, 11)) - X
        size = np.max(norm(change.reshape(-1, 3)).reshape(n, width), axis=1)
        X += change * np.repeat(np.minimum(1.0, 2.0 / size), width * 3)

    m = deform(X.reshape(n, width, 3))
    for actor, last in enumerate((61, 121)):
        m[:, last + 1] = _ankles(m, slug, wardrobe, actor)[:, last + 1]
    out = src.copy()
    out[frame] = m
    return out

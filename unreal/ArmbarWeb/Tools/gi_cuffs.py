"""Fit the exposed limbs and lined gi openings on the shared rest mesh.

Inputs are glTF metres, Y up. Work in centimetres with depth measured from
the hand or foot pivot towards the elbow or knee, positive inside the gi.
"""
import numpy as np

from pack_armbar import AXES


def _smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def _unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-8)


def _cloth(mesh, origin, axes, joint, arm):
    p, n, j, w, colors, _ = mesh
    local = (p - origin) @ axes * 100
    depth = local[:, 2]
    radial = np.linalg.norm(local[:, :2], axis=1)
    hem = 1.96 if arm else 4.26
    end = 20 if arm else 21
    use = (depth > 0) & (depth < end) & (radial < 12)
    d = depth[use]
    outward = _unit(local[use, :2])
    normal = n[use] @ axes
    inside = (normal[:, :2] * outward).sum(axis=1) < 0

    # Keep the rolled hem, taper the final folds, and turn the inner layer
    # towards the skin well inside the sleeve or trouser leg.
    taper = 1 - _smooth(hem + 1, end, d)
    inset = (1.15 if arm else 1.60) * taper
    lining = inside * _smooth(hem + .7, hem + 6, d) * (1 - _smooth(hem + 7, end, d))
    inset += lining * (3.55 if arm else 4.25)
    p[use] += ((3.10 if arm else 5.20) * taper)[:, None] * axes[:, 2] / 100
    p[use] -= (outward * inset[:, None]) @ axes[:, :2].T / 100
    if colors.dtype == np.uint8:
        shade = inside * (.24 + .60 * _smooth(hem, hem + 5, d))
        colors[use, :3] = np.rint(colors[use, :3] * (1 - shade[:, None]))

    # A thumb or toe must never pull one side of the rim out of round.
    j[use] = [joint-1, 0, 0, 0]
    w[use] = [1, 0, 0, 0]


def _limb(mesh, origin, axes, joint, arm):
    p, n, j, w, colors, tri = mesh
    local = (p - origin) @ axes * 100
    depth = local[:, 2]
    # The source hands and feet were cut out along irregular triangle edges.
    # Slice at a complete cross-section, preserving every finger and toe.
    cut = .32 if arm else 3.4
    remove = (depth > cut) & (depth < 25) & (np.linalg.norm(local[:, :2], axis=1) < 10)
    count = remove[tri].sum(axis=1)
    crossings = {}
    rim, faces = [], []
    for triangle in tri[(count == 1) | (count == 2)]:
        polygon = []
        for a, b in zip(triangle, np.roll(triangle, -1)):
            if not remove[a]:
                polygon.append(a)
            if remove[a] != remove[b]:
                edge = (b, a) if remove[a] else (a, b)
                idx = crossings.setdefault(edge, len(crossings))
                polygon.append(len(p) + idx)
                if remove[a]:
                    enter = idx
                else:
                    leave = idx
        rim.append((enter, leave))
        for k in range(2, len(polygon)):
            faces.append([polygon[0], polygon[k-1], polygon[k]])

    a, b = np.array(list(crossings)).T
    fraction = (cut - depth[a]) / (depth[b] - depth[a])

    def sample(values):
        return (1 - fraction[:, None]) * values[a] + fraction[:, None] * values[b]

    # Grow the wrist into a forearm and the ankle into a calf. Fade out
    # wrist/ankle rotation and occlude the skin as it enters the fabric.
    section = sample(local)[:, :2]
    start_normal = sample(n)
    pigment = sample(colors)
    distal = sample((w * (j == joint)).sum(axis=1, keepdims=True))[:, 0]
    rings = [0, 1, 2.5, 4.5, 6.5, 9, 12] + ([] if arm else [15, 18])
    points, normals, weights, attributes = [], [], [], []
    base_radius = np.array([2.50, 2.05] if arm else [2.85, 4.12])
    center = np.array([0., 0.] if arm else [.42 * np.sign(origin[0]), -.4])
    direction = _unit((section - center) / base_radius)
    for step in rings:
        d = cut + step
        growth = _smooth(0, 16, step)
        radius = base_radius + growth * np.array([1.45, 1.25])
        offset = center if arm else center + [0., .095 * step]
        blend = _smooth(0, 4, step)
        profile = (1 - blend) * section + blend * (offset + direction * radius)
        ring = np.column_stack((profile, np.full(len(profile), d)))
        points.append(origin + ring @ axes.T / 100)
        normal = _unit(direction / radius) @ axes[:, :2].T
        normals.append(_unit((1 - blend) * start_normal + blend * normal))
        bend = distal * (1 - _smooth(-.8, 5, step))
        weights.append(np.column_stack((1 - bend, bend, np.zeros((len(bend), 2)))))
        attr = pigment.copy()
        if colors.dtype == np.uint8:
            shade = .14 * _smooth(2, 6, step) + .68 * _smooth(5, 11, step)
            attr[:, :3] *= 1 - shade
            attr = np.rint(attr)
        attributes.append(attr)

    # Extrude each clipped edge in its original winding, keeping UV splits.
    stride = len(crossings)
    for level in range(len(rings)-1):
        for i, k in rim:
            u = len(p) + level*stride + i
            v = len(p) + level*stride + k
            faces.extend([[u, v, v+stride], [u, v+stride, u+stride]])
    joints = np.tile([joint-1, joint, 0, 0], (stride * len(rings), 1))
    return (np.vstack([p, *points]).astype(p.dtype), np.vstack([n, *normals]).astype(n.dtype),
            np.vstack([j, joints]).astype(j.dtype), np.vstack([w, *weights]).astype(w.dtype),
            np.vstack([colors, *attributes]).astype(colors.dtype),
            np.vstack([tri[count == 0], faces]).astype(tri.dtype))


def fit_cuffs(rig, key, p, n, j, w, colors, tri):
    """Fit a garment or body, interpolating packed colors or GLB attributes."""
    skin = rig.doc["skins"][0]
    inverse = rig.array(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    mesh = p, n, j, w, colors, tri
    for joint in (8, 32, 57, 62):
        arm = joint < 55
        if key not in ("body", "jacket" if arm else "pants"):
            continue
        origin = np.linalg.inv(inverse[joint])[:3, 3]
        axes = np.eye(3)[:, [2, 1, 0] if arm else [0, 2, 1]]
        if arm:
            axes[:, 2] *= -np.sign(origin[0])
        if key == "body":
            mesh = _limb(mesh, origin, axes, joint, arm)
        else:
            _cloth(mesh, origin, axes, joint, arm)
    return mesh


def blend_cuff_skin(rig, position, joints, weights):
    """Share the turn across the source skin and its extension, in Z-up cm."""
    inverse = rig.array(rig.doc["skins"][0]["inverseBindMatrices"])
    bind = np.linalg.inv(inverse.reshape(-1, 4, 4).transpose(0, 2, 1))[:, AXES, 3] * 100
    for joint in (8, 32, 57, 62):
        arm = joint < 55
        delta = position - bind[joint]
        depth = -np.sign(bind[joint, 0]) * delta[:, 0] if arm else delta[:, 2]
        radius = np.linalg.norm(delta[:, [2, 1] if arm else [0, 1]], axis=1)
        end, span = (4, 7.5) if arm else (10.5, 15)
        inner, outer = (3.3, 4.5) if arm else (5.3, 7.5)
        use = (depth > -3) & (depth < end + 2) & (radius < outer)
        d = depth[use]
        # Use one rotation weight around each cross-section. Feather into
        # the palm or instep and retain independent motion of the digits.
        curve = np.clip((end - d) / span, 0, 1)
        fade = _smooth(-3, -.5 if arm else -1, d)
        fade *= 1 - _smooth(inner, outer, radius[use])

        bones, w = joints[use], weights[use]
        pair = (bones == joint) | (bones == joint - 1)
        mass = (w * pair).sum(axis=1)
        original = (w * (bones == joint)).sum(axis=1)
        distal = original + fade * (mass * curve - original)
        free = pair | (w == 0)
        if (free.sum(axis=1) < 2).any():
            raise ValueError("No room for wrist or ankle weights")
        slots = np.arange(len(w))[:, None], np.argsort(~free, axis=1)[:, :2]
        bones[slots] = [joint - 1, joint]
        w[slots] = np.column_stack((mass - distal, distal))
        joints[use], weights[use] = bones, w

"""Fit JiuQuest's two animated head assets to the shared Unreal grappling rig."""

from functools import lru_cache

import numpy as np
from PIL import Image

from pack_armbar import AXES, ROOT, VERTEX, Armbar


ASSETS = ROOT.parents[1] / "public/assets"
HEADS = ("original", "tuya")
EMBLEMS = ("lion", "phoenix")
# Socket centres measured in metres in the corresponding head joint's coordinates.
SOCKETS = ((.035, .047, .086), (.032, .047, .086))
BASE_SOCKET = (.033, .047, .085)


def _offsets(asset):
    return np.cumsum([0] + [len(s["joints"]) for s in asset.doc["skins"]])


@lru_cache(maxsize=4)
def _head(asset, actor):
    skin = asset.doc["skins"][actor]
    index = next(k for k, i in enumerate(skin["joints"])
                 if asset.doc["nodes"][i]["name"].endswith("_Head"))
    inverse = asset.array(skin["inverseBindMatrices"]).reshape(-1, 4, 4)[index].T
    return index, inverse, np.linalg.inv(inverse)


def add_eyes(asset, palette, detailed=False, chin_release=None):
    """Aim each eyeball at the partner using four extra skin matrices in UE cm."""
    offsets = _offsets(asset)
    heads, bases, targets = [], [], []
    for actor in range(2):
        index, _, bind = _head(asset, actor)
        head = palette[:, offsets[actor] + index].astype(float)
        basis = bind[AXES, :3].astype(float)
        # Aim slightly inside the face to reduce convergence when heads touch.
        target = (bind[AXES, 3] + basis @ [0, .046, .052]) * 100
        heads.append(head)
        bases.append(basis)
        targets.append(head[:, :, :3] @ target + head[:, :, 3])

    eyes = []
    for actor in range(2):
        head, basis = heads[actor], bases[actor]
        _, _, bind = _head(asset, actor)
        dx, y, z = SOCKETS[actor] if detailed else BASE_SOCKET
        origin = (bind[AXES, 3] + basis @ [0, y, z]) * 100
        orientation = head[:, :, :3] @ basis
        target = targets[1 - actor] - (head[:, :, :3] @ origin + head[:, :, 3])
        local = np.einsum("fji,fj->fi", orientation, target)
        # Allow the eyes to relax when the opponent goes behind the head.
        distance = np.maximum(np.linalg.norm(local, axis=1), 1)
        visibility = np.clip((local[:, 2] / distance + .48) / .65, 0, 1)
        for side in (-1, 1):
            x = local[:, 0] - side * dx * 100 * np.minimum(distance / 38, 1)
            yaw = np.arctan2(x, np.maximum(local[:, 2], 1))
            pitch = np.arctan2(local[:, 1], np.hypot(x, local[:, 2]))
            angles = np.column_stack((yaw, pitch))
            limits = np.deg2rad([16, 10])
            if chin_release is not None:
                # Follow a lower partner with the eyes as the chin comes up.
                limits = np.broadcast_to(limits, angles.shape).copy()
                limits[:, 1] += np.deg2rad(np.where(pitch < 0, .5 * chin_release[actor], 0))
            angles = limits * np.tanh(angles / limits) * visibility[:, None]
            # Smooth only gaze, preserving all of the recorded head motion.
            a = np.pad(angles, ((2, 2), (0, 0)), mode="edge")
            yaw, pitch = ((a[:-4] + 2*a[1:-3] + 3*a[2:-2] + 2*a[3:-1] + a[4:]) / 9).T
            cy, sy = np.cos(yaw), np.sin(yaw)
            cp, sp = np.cos(pitch), np.sin(pitch)
            turn = np.array([[cy, -sy*sp, sy*cp],
                             [np.zeros_like(cy), cp, sp],
                             [-sy, -cy*sp, cy*cp]]).transpose(2, 0, 1)
            centre = origin + side * dx * 100 * basis[:, 0]
            eye = head.copy()
            eye[:, :, :3] = orientation @ turn @ basis.T
            eye[:, :, 3] += (head[:, :, :3] - eye[:, :, :3]) @ centre
            eyes.append(eye)
    return np.concatenate((palette, np.stack(eyes, axis=1).astype(palette.dtype)), axis=1)


def _block(p, n, rgba, j, w, tri):
    # Reclaim vertices under the replacement heads and culled hair cards.
    used, indices = np.unique(tri.ravel(), return_inverse=True)
    v = np.empty(len(used), dtype=VERTEX)
    v["position"] = p[used][:, AXES] * 100
    v["normal"] = n[used][:, AXES]
    v["rgba"] = rgba[used]
    v["rgba"][:, 3] = 255
    v["joints"] = j[used]
    v["weights"] = w[used]
    return v, indices.ravel().astype("<u4")


def _hair(model, q, p, rgba, tri, actor):
    # The runtime material is opaque. Retain authored strands by sampling the
    # coverage inside each hair card, since card corners are fully transparent.
    uv = model.array(q["attributes"]["TEXCOORD_0"])[tri]
    texture = model.image(1)
    h, w = texture.shape[:2]
    samples = (uv + uv.mean(axis=1, keepdims=True)) * .5
    x, y = (samples * [w, h]).astype(int).transpose(2, 0, 1)
    coverage = texture[y % h, x % w, 3].mean(axis=1)
    tri = tri[coverage >= 24]
    # The bob follows the skull closely at the nape in ground positions.
    if actor:
        p[:, 0] = np.sign(p[:, 0]) * (np.minimum(abs(p[:, 0]), .085)
                                     + .036 * np.tanh(np.maximum(abs(p[:, 0]) - .085, 0) / .036))
        for axis, start, length in ((1, 0, .052), (2, -.080, .051)):
            d = p[:, axis] - start
            p[:, axis] = start + np.where(d < 0, length * np.tanh(d / length), d)
    highlights = np.clip((p[:, 1] - .05) / .14, 0, 1)
    rgba[:, :3] = rgba[:, :3] + [12, 10, 9] + highlights[:, None] * [12, 10, 8]
    return np.concatenate((tri, tri[:, ::-1]))


def _portrait(asset, actor, eye_joints):
    offsets = _offsets(asset)
    index, _, bind = _head(asset, actor)
    model = Armbar(ASSETS / "unreal-athlete/animated-heads" / (HEADS[actor] + ".glb"))
    for layer, q in enumerate(model.doc["meshes"][0]["primitives"]):
        at = q["attributes"]
        p = model.array(at["POSITION"]).copy()
        n = model.array(at["NORMAL"])
        tri = model.array(q["indices"]).reshape(-1, 3)
        rgba = model.colors(q, len(p))
        j = np.zeros((len(p), 4), dtype="<u2")
        w = np.zeros((len(p), 4), dtype="<f4")
        j[:, 0], w[:, 0] = offsets[actor] + index, 1
        if layer:
            tri = _hair(model, q, p, rgba, tri, actor)
        else:
            # The bottom strip of each portrait atlas is dedicated to both eyes.
            eyes = model.array(at["TEXCOORD_0"])[:, 1] > .88
            if eye_joints:
                j[eyes, 0] = offsets[-1] + 2 * actor + (p[eyes, 0] > 0)
            rgba[eyes, :3] = np.clip(rgba[eyes, :3].astype(float) * 1.36, 0, 255)
        yield _block(p @ bind[:3, :3].T + bind[:3, 3], n @ bind[:3, :3].T, rgba, j, w, tri)


def _patch(p, n, j, w, tri, actor, emblem=None):
    """Project the club emblem onto the jacket and inherit its skin weights."""
    centre, angle = [.144, 1.394, -.240], np.deg2rad(30)
    axis = np.array([np.cos(angle), 0, -np.sin(angle)])
    front = np.array([np.sin(angle), 0, np.cos(angle)])
    with Image.open(ASSETS / "emblems" / ((emblem or EMBLEMS[actor]) + ".png")) as art:
        art = art.convert("RGBA")
        size = 44
        colors = np.asarray(art.resize((size, size), Image.Resampling.LANCZOS)).reshape(-1, 4)
        width, height = .090 * art.width / art.height, .090
    rows, cols = np.mgrid[:size, :size]
    x = (cols.ravel() / (size - 1) - .5) * width
    y = (.5 - rows.ravel() / (size - 1)) * height
    surface = (p - centre) @ np.column_stack((axis, [0, 1, 0], front))
    # Only intersect nearby triangles. The most forward hit is the outer fold.
    extent = [width / 2, height / 2, .075]
    faces = surface[tri]
    candidates = ((faces.min(axis=1) < extent) &
                  (faces.max(axis=1) > np.negative(extent))).all(axis=1)
    depth = np.full(len(x), -np.inf)
    hit = np.zeros((len(x), 3), dtype=int)
    bary = np.zeros((len(x), 3))
    for ids in tri[candidates]:
        a, b, c = surface[ids]
        u, v = b - a, c - a
        det = u[0] * v[1] - u[1] * v[0]
        if abs(det) < 1e-11:
            continue
        s = ((x - a[0]) * v[1] - (y - a[1]) * v[0]) / det
        t = ((y - a[1]) * u[0] - (x - a[0]) * u[1]) / det
        z = a[2] + s * u[2] + t * v[2]
        mask = (s >= 0) & (t >= 0) & (s+t <= 1) & (z > depth)
        hit[mask] = ids
        bary[mask] = np.column_stack((1-s[mask]-t[mask], s[mask], t[mask]))
        depth[mask] = z[mask]
    a = (rows[:-1, :-1] * size + cols[:-1, :-1]).ravel()
    triangles = np.concatenate((np.column_stack((a, a + size, a + 1)),
                                np.column_stack((a + 1, a + size, a + size + 1))))
    visible = np.isfinite(depth) & (colors[:, 3] >= 65)
    triangles = triangles[visible[triangles].all(axis=1)]
    normal = (n[hit] * bary[:, :, None]).sum(axis=1)
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-6)
    points = (p[hit] * bary[:, :, None]).sum(axis=1) + normal * .0018
    # Combine influences common to multiple corners before keeping the top four.
    mass = np.zeros((len(x), int(j.max()) + 1))
    np.add.at(mass, (np.arange(len(x))[:, None, None], j[hit]), w[hit] * bary[:, :, None])
    joints = np.argpartition(-mass, 3, axis=1)[:, :4]
    weights = np.take_along_axis(mass, joints, axis=1)
    weights /= np.maximum(weights.sum(axis=1, keepdims=True), 1e-8)
    return _block(points, normal, colors, joints, weights, triangles)


def geometry(asset, detailed=False, swap=False, eye_joints=False):
    """Build one shared gi mesh. The Arena reversal changes only cloth colours."""
    offsets = _offsets(asset)
    parts = []
    meshes = {node["name"]: asset.doc["meshes"][node["mesh"]]["primitives"]
              for node in asset.doc["nodes"] if "mesh" in node}
    for node in asset.doc["nodes"]:
        if "mesh" not in node:
            continue
        actor = node["skin"]
        name = node["name"][len("Upper"):]
        gi = name in ("GiJacket", "GiPantsMesh")
        if not (gi or name == "Body" or (name == "Eyes" and not detailed) or
                (name.startswith("Belt") and detailed)):
            continue
        for layer, q in enumerate(meshes[node["name"]]):
            at = q["attributes"]
            p = asset.array(at["POSITION"])
            n = asset.array(at["NORMAL"])
            j = asset.array(at["JOINTS_0"]) + offsets[actor]
            w = asset.array(at["WEIGHTS_0"])
            tri = asset.array(q["indices"]).reshape(-1, 3)
            cloth = meshes["Upper" + name][layer] if gi else q
            rgba = asset.colors(cloth, len(p))
            if gi:
                if bool(actor) != bool(swap):
                    rgba[:, :3] = np.rint(rgba[:, :3] * [.145, .365, .67])
                if detailed and name == "GiJacket":
                    parts.append(_patch(p, n, j, w, tri, actor))
            elif name == "Body" and detailed:
                index, inverse, _ = _head(asset, actor)
                local = p @ inverse[:3, :3].T + inverse[:3, 3]
                head_weight = np.where(j == offsets[actor] + index, w, 0).sum(axis=1)
                # Retain an overlapping neck below the new jawline.
                cut = (head_weight >= .025) & (local[:, 1] > -.049 + .10 * local[:, 2])
                cut |= (head_weight > .25) & (local[:, 1] > -.079) & (local[:, 2] > .045)
                tri = tri[~cut[tri].all(axis=1)]
                skin = ([158, 99, 88], [126, 77, 62])[actor]
                tone = skin / np.median(rgba[:, :3], axis=0)
                rgba[:, :3] = np.clip(rgba[:, :3] * tone, 0, 255)
            elif name == "Eyes" and eye_joints:
                j = np.zeros_like(j)
                j[:, 0] = offsets[-1] + 2 * actor + (p[:, 0] > 0)
                w = np.zeros_like(w)
                w[:, 0] = 1
            elif name == "Belt":
                fabric = ([33, 32, 36], [102, 54, 150])[actor]
                value = rgba[:, :3].mean(axis=1, keepdims=True) / 32
                rgba[:, :3] = np.clip(fabric * value, 0, 255)
            elif name.startswith("BeltStripe"):
                rgba[:, :3] = [199, 47, 41] if not actor else [248, 232, 203]
            parts.append(_block(p, n, rgba, j, w, tri))
    if detailed:
        for actor in range(2):
            parts.extend(_portrait(asset, actor, eye_joints))

    vertices, indices = [], []
    start = 0
    for v, i in parts:
        vertices.append(v)
        indices.append(i + start)
        start += len(v)
    return np.concatenate(vertices), np.concatenate(indices)

"""Modular JiuQuest heads, grooms and facial hair for the two-player rig.

Each mesh is in the first player's rest pose, using his local joint indices.
The two eye matrices follow the skeleton. Only the face uses the alpha channel
as a tint mask. Its eye vertices are tagged 254 so the skin tint skips them.
"""

import json

import numpy as np
from PIL import Image

from library_style import ASSETS, _block, _head
from pack_armbar import Armbar
from portrait_nape import round_nape
from portrait_jaw import round_jaw


ATHLETES = ASSETS / "unreal-athlete"
FACES = ATHLETES / "animated-heads"
BEARDS = ATHLETES / "facial-hair-geometry"
NATIVE_TONES = json.loads((ASSETS.parents[1] / "src/unreal/animationSkinColors.json").read_text())
# Both renderers multiply portrait RGB by selected/native and body RGB by
# selected/160. Give them the same diffuse midtone before scene lighting.
SKIN_MIDTONE = np.array([.84, .795, .84])

# The card sections on these heads are the roster's authored donor grooms.
# Shaved has no part. The four close cuts use the fitted scalp surface.
GROOMS = {
    "fringe": "original", "curly-fade": "omari", "swept-up": "orlando",
    "afro-fade": "trey", "curly-bob": "tuya", "brush-cut": "victor",
    "layered-bob": "vivian", "messy-bob": "aera", "updo-buns": "aoi",
    "twisted-braids": "cameron", "short-casual": "bruce",
    "straight-bangs": "celeste", "braided-updo": "jelena",
}
CLOSE_CUTS = ("skin-fade", "coily-fade", "coil-buzz", "360-waves")
CENTRE = np.array([0, .071, .014])
RADII = np.array([.087, .117, .105])


def _unit(v):
    return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-8)


def _primitive(model, q):
    attrs = q["attributes"]
    return (model.array(attrs["POSITION"]), model.array(attrs["NORMAL"]),
            model.array(attrs["TEXCOORD_0"]), model.array(q["indices"]).reshape(-1, 3))


def _rigid(rig, p, n, colors, tri, eyes=None):
    head, _, bind = _head(rig, 0)
    j = np.zeros((len(p), 4), dtype="<u2")
    w = np.zeros((len(p), 4), dtype="<f4")
    j[:, 0], w[:, 0] = head, 1
    first_eye = len(rig.doc["skins"][0]["joints"])
    if eyes is not None:
        j[eyes, 0] = first_eye + (p[eyes, 0] > 0).astype(int)
    if colors.ndim == 1:
        grey = np.rint(np.clip(colors - np.median(colors[np.unique(tri)]) + 128, 55, 201))
        colors = np.column_stack((grey, grey, grey, np.full(len(p), 255)))
    v, idx = _block(p @ bind[:3, :3].T + bind[:3, 3], n @ bind[:3, :3].T,
                    colors, j, w, tri)
    if eyes is not None:
        v["rgba"][v["joints"][:, 0] >= first_eye, 3] = 254
    return v, idx


def _line(phi):
    """Height of the common hairline from the forehead around to the nape."""
    return np.interp(abs(phi), [0, .40, .64, .90, 1.15, 1.26, 1.53, 1.85, 2.09, 2.43, np.pi],
                     [.126, .130, .125, .114, .079, .082, .092, .088, .054, .026, .016])


def _scalp(p):
    # Leave the face, ears and jaws intact. Blend into the same crown across
    # the entire cast, so any haircut can be applied to any of the faces.
    local = (p - CENTRE) / RADII
    local[:, 1] *= np.where(local[:, 1] < 0, RADII[1] / .220, 1)
    line = _line(np.arctan2(local[:, 0], local[:, 2]))
    blend = np.clip((p[:, 1] - line + .024) / .021, 0, 1)
    blend *= blend * (3 - 2 * blend)
    return _unit(local), np.linalg.norm(local, axis=1), blend


def _surface(direction):
    result = direction * RADII
    result[:, 1] = np.where(direction[:, 1] < 0, direction[:, 1] * .220, result[:, 1])
    return result


def _fit_neck(v, indices, rig):
    """Fit the portrait in head-local cm, then skin it into the jacket opening."""
    head, _, bind = _head(rig, 0)
    axes = [0, 2, 1]
    p = (v["position"][:, axes] - bind[:3, 3] * 100) @ bind[:3, :3]
    x, y, z = p.T

    def fade(a, b, value):
        t = np.clip((value - a) / (b - a), 0, 1)
        return t*t*(3-2*t)

    # The portrait cut slopes up at the back. Follow it all the way around
    # the sides, keeping the chin, ears, eyes and hair on the skull.
    rear = fade(1.5, -5, z)
    throat = fade(4.5, .2, z)
    depth = -y + rear * 1.5
    amount = fade(.35, 6.2, depth) * throat
    fit = throat * fade(.35 - 1.6 * rear, 2.65 - 2.25 * rear, depth)
    mask = (fit > 0) & (v["joints"][:, 0] == head)

    # Fold the flared base inside the ~7 cm inner lip and carry it past
    # the body's first intact ring. The gi widens below this point.
    radius = np.hypot(x, z)
    limit = np.interp(depth, [-1, 0, 1.5, 3.5, 5.5, 7.2], [9.4, 8.75, 7.94, 6.65, 5.6, 4.75])
    scale = 1 - fit * np.maximum(0, 1 - limit / np.maximum(radius, .01))
    x *= scale
    z *= scale
    y -= (1.0 + 1.55 * rear) * amount

    # Soften the bend where the nape meets the skull. UV seams must move
    # together or the lower resolution heads split when they turn.
    tri = indices.reshape(-1, 3)
    _, welded = np.unique(np.round(p, 4), axis=0, return_inverse=True)
    source = welded[tri.ravel()]
    neighbor = tri[:, [1, 2, 0]].ravel()
    count = np.bincount(source)[welded]
    soften = .48 * fade(-.9, 1.5, depth) * fade(6.5, 4.5, depth) * fade(.5, -4, z)
    for _ in range(2):
        total = np.zeros_like(p)
        np.add.at(total, source, p[neighbor])
        p += soften[:, None] * (total[welded] / count[:, None] - p)
    v["position"][mask] = (p[mask] @ bind[:3, :3].T + bind[:3, 3]*100)[:, axes]

    # Match the collar's transition from head to neck and upper spine.
    follow = amount * (.92 + .06 * rear)
    spine = follow * (.23 + .27 * rear) * fade(-1, -8, y)
    v["joints"][mask, 1:3] = (53, 4)
    v["weights"][mask, :3] = np.column_stack((1-follow, follow-spine, spine))[mask]

    # Rebuild the shading across the curve, averaging duplicate UV vertices.
    a, b, c = v["position"][tri].transpose(1, 0, 2)
    face = np.cross(c-a, b-a)
    normals = np.zeros_like(v["normal"])
    for corner in tri.T:
        np.add.at(normals, welded[corner], face)
    fresh = _unit(normals[welded[mask]])
    blend = fit[mask, None]
    v["normal"][mask] = _unit((1-blend)*v["normal"][mask] + blend*fresh)
    return v, indices


def _finish_jaw(rig, verts, indices):
    # Some portraits have an open underside. Identify the chin rim after
    # welding UV duplicates so texture seams do not receive extra faces.
    head, _, bind = _head(rig, 0)
    axes = [0, 2, 1]
    local = (verts["position"][:, axes] - bind[:3, 3] * 100) @ bind[:3, :3]
    _, first, welded = np.unique(np.round(local, 4), axis=0, return_index=True, return_inverse=True)
    tri = welded[indices.reshape(-1, 3)]
    edges = np.stack([tri, np.roll(tri, -1, 1)], axis=-1).reshape(-1, 2)
    _, pick, count = np.unique(np.sort(edges, axis=1), axis=0, return_index=True, return_counts=True)
    rim = first[edges[pick[count == 1]]]
    rim = rim[(local[rim, 1] < -6.).all(axis=1)]
    front = rim[local[rim[:, 0], 2] > 4.]
    if not len(front):
        return verts, indices
    # Leave a separate neck opening hidden inside the collar alone.
    links = dict(rim.tolist())
    start = front[0, 0]
    loop = [start]
    while links[loop[-1]] != start:
        if len(loop) >= len(rim):
            raise ValueError("Invalid portrait rim")
        loop.append(links[loop[-1]])

    # Recess the underside within the rim. A wide opening spans the jaw
    # and the neck, while a small one follows just the tip of the chin.
    p = local[loop]
    mid = (p.min(axis=0) + p.max(axis=0)) * .5
    mid[1] = p[:, 1].max() + .24
    cap = verts[loop[:1]].copy()
    cap["position"] = (mid @ bind[:3, :3].T + bind[:3, 3] * 100)[axes]
    cap["normal"] = np.array([0., -.6, .8]) @ bind[:3, :3].T[:, axes]
    cap["joints"] = [head, 53, 0, 0]
    follow = .51 if mid[2] < 3 else 0.
    cap["weights"] = [1 - follow, follow, 0., 0.]
    cap["rgba"] = np.rint(verts["rgba"][loop].mean(axis=0))
    fan = np.column_stack((np.roll(loop, -1), loop, np.full(len(loop), len(verts))))
    return np.concatenate((verts, cap)), np.concatenate((indices.ravel(), fan.ravel())).astype("<u4")


def finish_skin(rig, name, vertices, indices):
    """Give both sides of the portrait join one diffuse colour and light response."""
    head, _, bind = _head(rig, 0)
    if name.startswith("face-"):
        reference = np.frombuffer(bytes.fromhex(NATIVE_TONES[name[5:]][1:]), dtype=np.uint8)
        vertices, indices = _finish_jaw(rig, vertices, indices)
        vertices, indices = round_nape(vertices, indices, bind, head, reference * SKIN_MIDTONE, CENTRE, RADII)
    axes = [0, 2, 1]
    basis = bind[:3, :3]
    p = (vertices["position"][:, axes] - bind[:3, 3] * 100) @ basis
    x, y, z = p.T

    def fade(start, end, value):
        t = np.clip((value - start) / (end - start), 0, 1)
        return t * t * (3 - 2 * t)

    # In head-local cm the nape joins lower than the throat. Feather out
    # along the chest and below the ears, keeping lips and cheek detail.
    front = fade(.5, 5., z)
    if name == "body":
        # The outer corners of the chest can peek above the far lapel
        # when a shoulder rolls forward. Taper both into the jacket.
        width = np.abs(x)
        taper = fade(6.8, 10., width) * fade(15., 12.5, width)
        taper *= fade(-16., -12.5, y) * fade(-7.5, -10., y) * fade(1., 4., z)
        vertices["position"][:, 1] -= 2.35 * taper
        vertices["position"][:, 2] -= .92 * taper
        reference = 160.
        blend = fade(-12., -8., y) * fade(10., 6.2, np.hypot(x, z))
    else:
        chin = fade(5.4, 9., z)
        blend = fade(.6 - 2.7 * chin, -3.7 - 2.2 * chin, y) * fade(8., 5.9, np.abs(x))
        blend *= fade(10., 7.8, z)

    # The two players multiply the face by selected/native and the torso
    # by selected/160. Match in that common space, before the lights move.
    ids = np.flatnonzero((blend > 0) & (vertices["rgba"][:, 3] == 255))
    mix = blend[ids, None]
    shadow = .952 - .04 * front[ids, None]
    target = reference * SKIN_MIDTONE * shadow
    rgb = vertices["rgba"][ids, :3].astype(float)
    vertices["rgba"][ids, :3] = np.rint(rgb + .96 * mix * (target - rgb))

    # Independent cut surfaces have opposing normals under the jaw.
    # Use a shared oval cross section, curving under the chin, so that
    # highlights pass continuously across the overlap as the neck turns.
    field = _unit(np.column_stack((x, -.52 - 1.45 * front, z + .48))[ids])
    normal = vertices["normal"][ids]
    follow = mix * .97
    vertices["normal"][ids] = _unit(normal + follow * ((field @ basis.T)[:, axes] - normal))
    if name.startswith("face-"):
        vertices, indices = round_jaw(vertices, indices, bind, head, reference * SKIN_MIDTONE)
    return vertices, indices


def _skin_detail(p, rgb, cheek):
    # Preserve the portrait's local colour and shading relative to its cheeks.
    # Limit excess blue in lip and eye shadows when lightening a dark atlas.
    relative = rgb / np.maximum(cheek, 1)
    light = relative @ [.55, .40, .05]
    detail = light[:, None] + (relative - light[:, None]) * [.78, .78, .40]
    detail[:, 1] = np.minimum(detail[:, 1], detail[:, 0] + .04)
    detail[:, 2] = np.minimum(detail[:, 2], np.minimum(detail[:, 0] + .045, detail[:, 1] + .22))

    # The original grooms also cast baked shadows below the hairline and
    # over the ears. Keep the eyebrows and the shading inside the ear.
    x, y, z = p.T
    forehead = np.clip((y - .069) / .017, 0, 1)
    ears = np.clip((abs(x) - .056) / .013, 0, 1) * np.clip((.052 - z) / .026, 0, 1)
    coverage = np.maximum(forehead * .93, ears * .78)
    return np.clip(detail + coverage[:, None] * np.maximum(.98 - detail, 0), 0, 1.18)


def _face(rig, model, face):
    q = model.doc["meshes"][0]["primitives"][0]
    p, n, uv, tri = _primitive(model, q)
    rgba = model.colors(q, len(p))
    eyes = uv[:, 1] > .88
    direction, _, blend = _scalp(p)
    blend[eyes] = 0
    # The source atlas bakes a shadow and roots into the scalp below the cards.
    # Replace that pigment with the face's own skin for the shaved selection.
    cheeks = (~eyes & (p[:, 2] > .078) & (np.abs(p[:, 0]) > .021)
              & (p[:, 1] < .029) & (p[:, 1] > .003))
    skin = np.median(rgba[cheeks, :3], axis=0)
    pigment = np.clip((skin.mean() - rgba[:, :3].mean(axis=1)) / 65, 0, 1)
    fade = np.minimum(1, blend * 1.4)[:, None]
    scalp = skin + (rgba[:, :3] - skin) * (.16 * (1 - pigment[:, None]))
    rgba[:, :3] = np.clip(rgba[:, :3] * (1 - fade) + scalp * fade, 0, 255)
    native = np.array(list(bytes.fromhex(NATIVE_TONES[face][1:])))
    detail = _skin_detail(p[~eyes], rgba[~eyes, :3], skin)
    rgba[~eyes, :3] = np.rint(detail * SKIN_MIDTONE * native)
    factor = blend[:, None]
    p = p * (1 - factor) + (CENTRE + _surface(direction)) * factor
    n = _unit(n * (1 - factor) + _unit(direction / RADII) * factor)
    return _fit_neck(*_rigid(rig, p, n, rgba, tri, eyes), rig)


def _cap(style):
    """A continuous root layer under the grooms, or a textured close crop."""
    close = style in CLOSE_CUTS
    rows, columns = (40, 96) if close else (14, 56)
    i, j = np.mgrid[1:rows + 1, :columns]
    phi = (j.ravel() / columns - .5) * (2 * np.pi)
    line = _line(phi) - CENTRE[1]
    theta = (i.ravel() / rows) * np.arccos(line / np.where(line > 0, RADII[1], .220))
    direction = np.column_stack((np.sin(phi) * np.sin(theta), np.cos(theta),
                                 np.cos(phi) * np.sin(theta)))
    direction = np.vstack(([0, 1, 0], direction))
    ring = np.arange(rows * columns).reshape(rows, columns) + 1
    right = np.roll(ring, -1, axis=1)
    tri = np.concatenate((np.column_stack((np.zeros(columns, dtype=int), ring[0], right[0])),
                          np.stack((ring[:-1], ring[1:], right[:-1]), axis=-1).reshape(-1, 3),
                          np.stack((right[:-1], ring[1:], right[1:]), axis=-1).reshape(-1, 3)))
    n = _unit(direction / RADII)
    p = _surface(direction) + CENTRE
    y = direction[:, 1]
    noise = np.random.default_rng(1093).uniform(-1, 1, len(p))
    shade = 112 + y * 24 + noise * 10
    thickness = .0018
    if style == "360-waves":
        ripple = np.sin(64 * np.arccos(y) + 1.3 * np.sin(12 * direction[:, 0]))
        thickness = .0032 + .00085 * ripple
        shade += ripple * 22
    elif style in ("coil-buzz", "coily-fade"):
        curl = np.sin(p[:, 0] * 412) * np.sin(p[:, 2] * 465) + .8 * noise
        high = np.clip((y - .11) * 1.7, 0, 1)
        thickness = .0046 + .0016 * curl
        if style == "coily-fade":
            thickness = .0018 + high * (.012 + .0032 * curl)
            shade += 29 * (1 - high)
        shade += curl * 22
    elif style == "skin-fade":
        high = np.clip((y - .16) * 1.65, 0, 1)
        thickness = .0014 + high * (.005 + .0005 * noise)
        shade += 42 * (1 - high)
    return p + n * np.asarray(thickness).reshape(-1, 1), n, shade, tri


def _cards(model, q, donor):
    # Each section of a multi-part groom has its own alpha atlas. Sample
    # interior points instead of corners, which are transparent on most cards.
    p, n, uv, tri = _primitive(model, q)
    material = model.doc["materials"][q["material"]]["pbrMetallicRoughness"]
    texture = model.doc["textures"][material["baseColorTexture"]["index"]]
    atlas = model.image(texture["source"])
    h, w = atlas.shape[:2]
    points = uv[tri]
    sample = .5 * (points + points.mean(axis=1, keepdims=True))
    x, y = (sample * [w, h]).astype(int).transpose(2, 0, 1)
    alpha = atlas[y % h, x % w, 3].mean(axis=1)
    keep = alpha >= 24
    ids, tri = np.unique(tri[keep].ravel(), return_inverse=True)
    tri = tri.reshape(-1, 3)
    p, n = p[ids], n[ids]
    density = np.zeros(len(p))
    np.maximum.at(density, tri, alpha[keep, None])

    # Move the roots by the donor's measured scalp displacement. Outer curls,
    # braids and flyaways keep their distance from those roots.
    axis, radius, blend = _scalp(donor)
    selected = (blend > .9) & (radius > .65)
    axis, radius = axis[selected], radius[selected]
    direction, _, _ = _scalp(p)
    for start in range(0, len(p), 512):
        sl = slice(start, start + 512)
        score = direction[sl] @ axis.T
        influence = np.maximum(score - .945, 0) ** 2
        correction = (influence @ (1 - radius)) / np.maximum(influence.sum(axis=1), 1e-5)
        p[sl] += _surface(direction[sl]) * correction[:, None]

    # Keep long sections clear of the shoulders and raised lapels on the mat.
    for dim, edge, span in ((1, -.010, .058), (2, -.116, .067)):
        d = p[:, dim] - edge
        p[:, dim] = edge + np.where(d < 0, span * np.tanh(d / span), d)
    shade = 119 + 28 * np.clip(p[:, 1] / .20, 0, 1) - .10 * density
    return p, n, shade, np.concatenate((tri, tri[:, ::-1]))


def _haircut(rig, style):
    pieces = [_cap(style)]
    if style in GROOMS:
        model = Armbar(FACES / (GROOMS[style] + ".glb"))
        skin, *cards = model.doc["meshes"][0]["primitives"]
        donor = model.array(skin["attributes"]["POSITION"])
        pieces.extend(_cards(model, layer, donor) for layer in cards)
    p, n, shade, tri = zip(*pieces)
    offsets = np.cumsum([0] + [len(v) for v in p])
    triangles = np.concatenate([t + i for t, i in zip(tri, offsets)])
    return _rigid(rig, np.concatenate(p), np.concatenate(n), np.concatenate(shade), triangles)


def _beards(rig, face):
    folder = BEARDS / face
    if not folder.is_dir():
        return
    model = Armbar(BEARDS / (face + ".glb"))
    p, n, uv, tri = _primitive(model, model.doc["meshes"][0]["primitives"][0])
    # Lower-detail presets have relatively large jaw triangles. Split their
    # edges once to preserve the upper lip and corners of the moustache.
    if len(tri) < 3000:
        edges = np.stack((tri, np.roll(tri, -1, axis=1)), axis=-1)
        unique, mid = np.unique(np.sort(edges.reshape(-1, 2), axis=1), axis=0, return_inverse=True)
        ab, bc, ca = (mid.reshape(-1, 3) + len(p)).T
        a, b, c = tri.T
        tri = np.vstack([np.column_stack(t) for t in
                         ((a, ab, ca), (ab, b, bc), (ca, bc, c), (ab, bc, ca))])
        p, n, uv = (np.vstack((arr, arr[unique].mean(axis=1))) for arr in (p, n, uv))
        n = _unit(n)
    for path in sorted(folder.glob("*.png")):
        with Image.open(path) as image:
            pixels = np.asarray(image.convert("RGBA"))
        h, w = pixels.shape[:2]
        x, y = (uv * [w, h]).astype(int).T
        color = pixels[y.clip(0, h - 1), x.clip(0, w - 1)].astype(float)
        coverage = color[:, 3]
        alpha = coverage[tri].mean(axis=1)
        threshold = 39
        if path.stem == "stubble":
            # Sparse follicles stay distinct on the opaque material.
            threshold = 43 + np.random.default_rng(230).uniform(0, 95, len(alpha))
        chosen = tri[alpha > threshold]
        lift = .0025 if path.stem == "short-beard" else .00065
        positions = p + n * (coverage[:, None] / 255) * lift
        shade = .31 * color[:, :3].mean(axis=1) - .18 * coverage
        v, idx = _rigid(rig, positions, n, shade, chosen)
        yield "beard-" + face + "-" + path.stem, v, idx


def head_parts(rig):
    """Yield (part name, VERTEX array, flat uint32 indices) in local joint order."""
    for source in sorted(FACES.glob("*.glb")):
        yield "face-" + source.stem, *_face(rig, Armbar(source), source.stem)
        yield from _beards(rig, source.stem)
    for style in (*GROOMS, *CLOSE_CUTS):
        yield "hair-" + style, *_haircut(rig, style)

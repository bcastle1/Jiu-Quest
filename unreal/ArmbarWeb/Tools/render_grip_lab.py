"""Render the silent grip loops for the Position Lab.

Run with the study packer's Python dependencies plus moderngl, glcontext,
embreex and FFmpeg (libx264). Requires an OpenGL 3.3 context. --output sets
a staging directory for inspecting renders before replacing public assets.
"""

import argparse
import gzip
import json
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import moderngl as gl
import numpy as np
from embreex.mesh_construction import TriangleMesh
from embreex.rtcore_scene import EmbreeScene
from gi_fingers import BONES
from library_motion import smooth, turn, unit
from pack_armbar import FPS, ROOT, VERTEX, Armbar
from PIL import Image
from rear_takedown_grip import clasp
from render_storage import prepare_output
from scipy.spatial.transform import Rotation
from source_holds import _rest
from wrist_grip_lab import wrist_poses

REPO = ROOT.parents[1]
ASSETS = REPO / "public/assets"
WRISTS = ((8, 1), (32, -1))
WRIST_GRIPS = ("monkey", "thumb")
GRIPS = ("s", "gable", *WRIST_GRIPS)


def s_grip(rest, t):
    # Pass the two hooks alongside each other, then draw them together.
    reach = smooth(0, 0.69, t)
    bend = smooth(0.08, 0.68, t)
    y = 5.9 - 5.65 * smooth(0.59, 1, t)
    x = 22.3 - 12.2 * reach + 0.8 * smooth(3.5, 1.8, y) + 0.25 * smooth(1, 0.25, y)
    z = 7.5 - 3.1 * reach + 0.31 * smooth(3.5, 2.2, y) - 0.14 * smooth(0.9, 0.25, y)
    m = clasp(
        rest,
        x=x,
        y=y,
        z=z,
        thumb=(0, -3 - 22 * bend, -6 * bend),
        curl=0.11 + 0.89 * bend,
    )
    for w, _ in WRISTS:
        m[w - 1] = m[w]
    return m


def gable_grip(rest, t):
    # Press the palms together first, then wrap all four fingers around the
    # opposite hand. The thumb travels alongside its own index finger.
    reach = smooth(0, 0.64, t)
    press = smooth(0.28, 0.8, t)
    curl = 0.10 + 0.90 * smooth(0.65, 1, t)
    m = clasp(rest, x=22 - 16.7 * reach, y=-0.6 - 1.7 * reach, z=8.3 - 5.17 * press)
    bends = np.array([[38, 57, 36], [44, 71, 45], [54, 78, 51], [64, 84, 60]])
    bends = bends * np.array([0.79, 0.90, 0.93, 0.90])[:, None] * curl
    forearm = Rotation.from_euler("z", 14 + 34 * reach, degrees=True).as_matrix()
    for k, (w, sign) in enumerate(WRISTS):
        pivot = m[w] @ np.r_[rest[w], 1]
        m[w - 1, :, :3] = forearm @ m[w, :, :3]
        m[w - 1, :, 3] = pivot - m[w - 1, :, :3] @ rest[w]
        for digit, ids in enumerate(BONES[k, :4]):
            for i, j in enumerate(ids):
                parent = w if i == 0 else j - 1
                spread = (-4, -1, 2, 6)[digit] if i == 0 else 0
                rot = Rotation.from_euler(
                    "zy", [sign * spread, sign * bends[digit, i]], degrees=True
                )
                m[j, :, :3] = m[parent, :, :3] @ rot.as_matrix()
                m[j, :, 3] = m[parent] @ np.r_[rest[j], 1] - m[j, :, :3] @ rest[j]
            shift = (-0.38, -0.13, 0.21, 0.35)[digit] * reach
            m[ids, :, 3] += m[w, :, :3] @ [0, shift, 0]

        targets = np.array(
            [
                [3.8 * sign, 0.9, 0.68],
                [3.7 * sign, 0.3, -0.06],
                [3.15 * sign, -0.35, -1.25],
            ]
        )
        targets[:, 1] += np.array([0.55, 0.18, 0.18]) * (1 - reach)
        targets[:, 2] -= 0.28 * (1 - reach)
        for i, j in enumerate(BONES[k, 4]):
            parent = w if i == 0 else j - 1
            axis = rest[j] - rest[j - 1] if i else rest[j + 1] - rest[j]
            m[j, :, :3] = m[w, :, :3] @ turn(axis[None], targets[i, None], 130)[0]
            m[j, :, 3] = m[parent] @ np.r_[rest[j], 1] - m[j, :, :3] @ rest[j]
            if i == 0:
                m[j, :, 3] += m[w, :, :3] @ [0, 0.8, 1.0]
    return m


def hand_mesh():
    """Read both hands from the same packed skin used by the paired take."""
    manifest = json.loads(
        (REPO / "src/unreal/studyAssets.json").read_text(encoding="utf8")
    )
    data = gzip.decompress((ASSETS / "study-cast" / manifest["body"]).read_bytes())
    count = int.from_bytes(data[:4], "little")
    vertices = np.frombuffer(data, VERTEX, count=count, offset=8)
    indices = np.frombuffer(data, "<u4", offset=8 + count * VERTEX.itemsize).reshape(
        -1, 3
    )
    indices = indices[(abs(vertices["position"][indices, 0]) > 51).all(1)]
    return shell(vertices, indices)


def skin(m, vertices, long_sleeve=False):
    bind = vertices["position"]
    p = np.einsum(
        "vjki,vi,vj->vk",
        m[vertices["joints"]],
        np.c_[bind, np.ones(len(vertices))],
        vertices["weights"],
    )
    # Extend the cut ends that are normally hidden under the gi sleeves
    # so the forearms continue out of the close-up during the orbit.
    for wrist, sign in WRISTS:
        x = bind[:, 0] * sign
        extension = np.maximum(0, 67 - x) * (x > 45)
        extension *= 1.7
        if long_sleeve:
            extension += 10 * np.maximum(0, 62 - x) * (x > 45)
        p -= extension[:, None] * sign * m[wrist - 1, :, 0]
    return p


def shell(v, tr):
    """Weld the seams, then check face winding against stored vertex normals."""
    ids, back = np.unique(tr, return_inverse=True)
    _, i, orig = np.unique(
        np.round(v["position"][ids], 4), axis=0, return_index=True, return_inverse=True
    )
    tri = orig.ravel()[back].reshape(-1, 3)
    p = v["position"][ids[i]]
    sign = np.sign(
        (
            np.cross(p[tri[:, 1]] - p[tri[:, 0]], p[tri[:, 2]] - p[tri[:, 0]])
            * v["normal"][ids[i]][tri[:, 0]]
        ).sum()
    )
    if sign < 0:
        tri = tri[:, ::-1]
    return v[ids[i]], np.ascontiguousarray(tri, dtype=np.int32)


def norm(p, t):
    nor = unit(np.cross(p[t[:, 1]] - p[t[:, 0]], p[t[:, 2]] - p[t[:, 0]]))
    a = np.zeros_like(p)
    for b in t.T:
        np.add.at(a, b, nor)
    return unit(a)


def subdiv(p, t):
    """Apply one subdivision pass to soften the silhouette of the posed fingers."""
    e = np.concatenate([t[:, [0, 1]], t[:, [1, 2]], t[:, [2, 0]]])
    edges, indices = np.unique(np.sort(e, axis=1), axis=0, return_inverse=True)
    a, b, c = (indices.ravel() + len(p)).reshape(3, -1)
    f, g, h = t.T
    tri = (
        np.array([[f, a, c], [g, b, a], [h, c, b], [a, b, c]])
        .transpose(0, 2, 1)
        .reshape(-1, 3)
    )
    center = p[edges].mean(1)
    third = np.zeros_like(center)
    np.add.at(third, indices.ravel(), p[np.r_[h, f, g]])
    midpoint = center * 0.75 + third * 0.125
    boundary = np.bincount(indices.ravel()) == 1
    midpoint[boundary] = center[boundary]
    neighbors = np.zeros_like(p)
    np.add.at(neighbors, edges, p[edges[:, ::-1]])
    count = np.bincount(edges.ravel())[:, None]
    return np.vstack([p * 0.72 + neighbors * 0.28 / count, midpoint]), tri.astype("i")


def ao(p, normal, t, samples):
    """Sample a fixed sphere of rays for stable contact shadows during the orbit."""
    scene = EmbreeScene()
    _mesh = TriangleMesh(
        scene, np.ascontiguousarray(p, dtype="f"), np.ascontiguousarray(t, dtype="i")
    )
    i = np.arange(samples) + 0.5
    z = 2 * i / samples - 1
    r = np.sqrt(1 - z * z)
    dirs = np.array([np.cos(i * 2.39996) * r, np.sin(i * 2.39996) * r, z]).T
    weights = np.maximum(0, normal @ dirs.T)
    ii, jj = np.where(weights > 0)
    start = (p + normal * 0.035)[ii].astype("f")
    dirs = dirs[jj].astype("f")
    hit = scene.run(start, dirs, query="DISTANCE")
    weights[ii, jj] *= 1 - 0.92 * np.exp(-np.maximum(0, hit) / 5)
    return np.clip(weights.sum(1) / (samples / 4), 0, 1)


def create_renderer():
    ctx = gl.create_standalone_context()
    prog = ctx.program(
        vertex_shader="""#version 330
in vec3 p,n;
in float occlusion;
in vec3 color;
out vec3 normal,albedo;
out float occ;
uniform mat3 camera;
uniform float width;
void main(){
 vec3 q=camera*p;
 gl_Position=vec4(q.x*2/width, q.y*2.666667/width, -q.z/100,1.);
 normal=camera*n;albedo=color;occ=occlusion;
}
""",
        fragment_shader="""#version 330
in vec3 normal,albedo;
in float occ;
out vec4 pixel;
void main(){
 vec3 N=normalize(normal), L=normalize(vec3(-.48,.86,.69));
 float diff=clamp((dot(N,L)+.30)/1.30,0.,1.);
 float rim=pow(clamp(1.-abs(N.z),0.,1.),3.);
 vec3 lit=vec3(.42,.41,.45)+vec3(.8,.76,.7)*diff+vec3(.10,.15,.24)*max(0.,N.x);
 float glint=pow(max(0.,dot(N,normalize(L+vec3(0.,0.,1.)))),26.);
 vec3 rgb=(lit*albedo+vec3(.065,.055,.05)*glint)*pow(occ,1.5)+vec3(.20,.25,.32)*rim*occ;
 pixel=vec4(pow(max(vec3(0.),rgb),vec3(1./2.2)),1.);
}
""",
    )
    bg = ctx.program(
        vertex_shader="""#version 330
out vec2 uv;
void main(){vec2 v=vec2((gl_VertexID << 1) & 2,gl_VertexID & 2); uv=v; gl_Position=vec4(2.*v-1.,.999,1.);}
""",
        fragment_shader="""#version 330
in vec2 uv;
out vec4 pixel;
void main(){
 vec2 st=(uv-vec2(.5,.52))*vec2(1.15,1.);
 float a=exp(-4.1*dot(st,st));
 vec3 c=mix(vec3(.018,.043,.088),vec3(.135,.245,.32),a);
 c+=.018*uv.y;
 pixel=vec4(c,1.);
}
""",
    )
    return ctx, prog, bg


def draw(renderer, points, triangles, view, width, partner=0, wrist_turn=0, focus=None):
    ctx, prog, bg = renderer
    camera = (
        np.eye(3)[[0, 2, 1]]
        @ Rotation.from_euler("zxy", view, degrees=True).as_matrix()
    )
    if wrist_turn:
        camera = camera @ Rotation.from_euler("y", -wrist_turn, degrees=True).as_matrix()
    if focus is not None:
        # Track both hands in screen space even as the wrist turns. The long
        # forearms extend out of shot and must not pull the focus off the fingers.
        xy = points[focus] @ camera[:2].T
        center = (xy.min(axis=0) + xy.max(axis=0)) / 2
        if np.any(np.abs(xy - center) > width * np.array([0.47, 0.35])):
            raise ValueError("Grip close-up cuts into the hand or wrist margin")
        points = points - center @ camera[:2]
    p, t = subdiv(points, triangles)
    normal = norm(p, t)
    occlusion = ao(p, normal, t, samples=92)
    color = np.tile([0.72, 0.376, 0.235], (len(p), 1))
    if partner:
        # Subdivision stores four blocks of child faces in source order.
        color[t.reshape(4, -1, 3)[:, :partner]] = [0.35, 0.155, 0.092]
    data = np.c_[p, normal, occlusion, color].astype("f")
    prog["camera"].write(np.ascontiguousarray(camera.T, dtype="f"))
    prog["width"].value = width
    target = ctx.simple_framebuffer((1600, 1200))
    target.use()
    target.clear(0, 0, 0, 1)
    ctx.enable_only(gl.DEPTH_TEST)
    background = ctx.vertex_array(bg, [])
    vb, ib = ctx.buffer(data), ctx.buffer(t)
    hands = ctx.vertex_array(
        prog, [(vb, "3f 3f 1f 3f", "p", "n", "occlusion", "color")], ib
    )
    try:
        background.render(vertices=3)
        hands.render()
        image = Image.frombytes(
            "RGB", target.size, target.read(components=3), "raw", "RGB", 0, -1
        )
        return image.resize((960, 720), Image.Resampling.LANCZOS)
    finally:
        for obj in (hands, vb, ib, background, target):
            obj.release()


def wrist_frame(renderer, rest, mesh, opposed, t, orbit):
    vertices, triangles = mesh
    # Use the same mesh for the gripping hand and the partner's wrist.
    keep = vertices["position"][:, 0] > 0
    vertices = vertices[keep]
    triangles = np.cumsum(keep)[triangles[keep[triangles[:, 0]]]] - 1
    points, faces = [], []
    for i, pose in enumerate(wrist_poses(rest, opposed, t)):
        # Only the partner's hand is reflected.
        faces.append((triangles[:, ::-1] if i == 0 else triangles) + i * len(vertices))
        points.append(skin(pose, vertices, long_sleeve=True))

    # Lay the captured arm across the long axis of the 4:3 frame. Include
    # the fingers, palms and 3.5 cm of forearm behind each wrist joint.
    focus = np.tile(vertices["position"][:, 0] >= rest[8, 0] - 3.5, 2)
    view = np.array([39.0, -50.0, 44.0])
    wrist_turn = 0
    if opposed:
        # The captured forearm runs along Y. Orbit that axis to reveal the
        # thumb closing opposite the fingers without tilting the wrist.
        wrap = smooth(0.22, 0.9, t)
        wrist_turn = 140 * wrap + 18 * orbit
        width = 51 - 24 * smooth(0.21, 0.78, t) + 4 * orbit
    else:
        view += np.array([25, 16, -10]) * orbit
        width = 51 - 15 * smooth(0, 0.72, t) - 4 * orbit
    return draw(
        renderer, np.vstack(points), np.vstack(faces).astype("i"),
        view, width, partner=len(triangles), wrist_turn=wrist_turn, focus=focus,
    )


def frame(renderer, rest, mesh, name, t, orbit):
    if name in WRIST_GRIPS:
        return wrist_frame(renderer, rest, mesh, name == "thumb", t, orbit)
    vertices, triangles = mesh
    if name == "gable":
        pose = gable_grip(rest, t)
        view = (-40 - 10 * orbit, -40 + 20 * orbit, 4 + 12 * orbit)
        width = 54 - 24 * smooth(0, 0.87, t)
    else:
        pose = s_grip(rest, t)
        view = (-8 + 17 * orbit, -16 + 18 * orbit, 5 - 6 * orbit)
        width = 52 - 23 * smooth(0, 0.98, t)
    return draw(renderer, skin(pose, vertices), triangles, view, width)


def encode(renderer, rest, mesh, name, output):
    tag = name + "-grip"
    with TemporaryDirectory() as tmp:
        folder = Path(tmp)
        prepare_output(folder, dedicated=True)
        cache = {}
        for f in range(111):
            # Each wrist reach and curl already has its own easing.
            t = np.clip((f - 4) / 54, 0, 1) if name in WRIST_GRIPS else smooth(4, 58, f)
            orbit = np.sin(np.pi * smooth(61, 109, f)) ** 2
            key = round(t, 6), round(orbit, 6)
            if key not in cache:
                cache[key] = frame(renderer, rest, mesh, name, t, orbit)
            image = cache[key]
            image.save(folder / f"{f:03d}.png", compress_level=1)
            if f == 59:
                image.save(output / (tag + ".webp"), quality=94)
        # Keep the longer camera turn at normal speed on the way back.
        # Other grips release a little faster than the approach.
        release = 57 if name == "thumb" else 38
        for step in range(1, release + 1):
            f = 110 + step
            source = round(58 * (1 - step / (release + 1)))
            shutil.copyfile(folder / f"{source:03d}.png", folder / f"{f:03d}.png")
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-framerate",
                str(FPS),
                "-i",
                str(folder / "%03d.png"),
                "-an",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "15",
                "-g",
                str(FPS),
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                str(output / (tag + ".mp4")),
            ],
            check=True,
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ASSETS / "grips")
    parser.add_argument("--grip", action="append", choices=GRIPS, help="Render only this grip (repeatable)")
    args = parser.parse_args()
    prepare_output(args.output)
    rest = _rest(Armbar(ASSETS / "orbit/straight-arm-lock-opening.glb"))
    mesh = hand_mesh()
    renderer = create_renderer()
    try:
        for name in args.grip or GRIPS:
            encode(renderer, rest, mesh, name, args.output)
    finally:
        for obj in reversed(renderer):
            obj.release()


if __name__ == "__main__":
    main()

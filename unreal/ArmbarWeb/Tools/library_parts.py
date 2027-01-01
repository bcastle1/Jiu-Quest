"""Shared skeletal wardrobe for the Unreal game and inline player."""
import gzip
import hashlib
import struct

import numpy as np

from gi_cuffs import blend_cuff_skin, fit_cuffs
from gi_bends import ARMS, LEGS, knee_weights, sleeve_weights
from gi_torso import fit_torso
from gi_trousers import fit_trousers
from gi_hips import hem_weights, hip_weights
from gi_shoulders import blend_shoulders
from gi_collar import fit_collar, fit_side_collar
from gi_upper_arms import drape_sleeves, fit_upper_arms
from jacket_back import smooth_jacket
from library_heads import SKIN_MIDTONE, finish_skin, head_parts
from library_style import _block, _head, _patch
from pack_armbar import ROOT, VERTEX
from render_storage import prepare_output

DIR = ROOT / "Content/Playback/Wardrobe"
PUBLIC = ROOT.parents[1] / "public/assets/study-cast"
PATCHES = ("triangle", "lion", "phoenix", "mountain", "star", "wave")


def clothing(rig):
    names = {"GiJacket": "jacket", "GiPantsMesh": "pants", "Belt": "belt", "Body": "body"}
    names.update({f"BeltStripe_{i}": f"stripe-{i}" for i in range(1, 5)})
    for node in rig.doc["nodes"]:
        if "mesh" not in node or node["skin"] != 0:
            continue
        key = names.get(node["name"].removeprefix("Upper"))
        if not key:
            continue
        q, = rig.doc["meshes"][node["mesh"]]["primitives"]
        p, n, j, w = [rig.array(q["attributes"][name]).copy()
                      for name in ("POSITION", "NORMAL", "JOINTS_0", "WEIGHTS_0")]
        rgba = rig.colors(q, len(p))
        tri = rig.array(q["indices"]).reshape(-1, 3)
        if key == "jacket":
            # Round the nape of the gi into the shoulder panel. The rear
            # collar used to turn inward and leave a hollow above the back.
            _, inverse, bind = _head(rig, 0)
            x, y, z = (p @ inverse[:3,:3].T + inverse[:3,3]).T * 100
            collar = np.clip((-z-2)/3.5, 0, 1)*np.exp(-(x/6.7)**4)
            roll = np.interp(y, [-12,-9.6,-7.7,-5.9,-4.1,-2], [0,.28,1.39,.86,.46,0])
            p -= (roll * collar)[:,None] * bind[None,:3,2] / 100
            # Raise the rolled edge above the shoulder panel, feathering
            # the lift into the front lapels and the outer back.
            lip = np.clip((y + 7.5) / 3.3, 0, 1) * np.clip((6 - z) / 4, 0, 1)
            lip *= np.clip((10 - np.hypot(x, z)) / 2, 0, 1)
            p += (.012 * lip)[:, None] * bind[None, :3, 1]
            p, n, j, w = smooth_jacket(p, n, j, w, tri)
            for emblem in PATCHES:
                yield "patch-" + emblem, *_patch(p, n, j, w, tri, 0, emblem)
        elif key == "body":
            head, inverse, bind = _head(rig, 0)
            local = p @ inverse[:3, :3].T + inverse[:3, 3]
            weight = np.where(j == head, w, 0).sum(axis=1)
            cut = (weight >= .025) & (local[:, 1] > -.049 + .10 * local[:, 2])
            cut |= (weight > .25) & (local[:, 1] > -.079) & (local[:, 2] > .045)
            tri = tri[~cut[tri].all(axis=1)]
            # The source has bright palms, soles and chest with a different
            # white balance from the portraits. Retain creases and highlights
            # without amplifying that cast when the player changes skin tone.
            rgb = rgba[:, :3] * (160 / np.median(rgba[:, :3], axis=0))
            light = rgb @ [.2126, .7152, .0722]
            detail = np.clip(.38 * (light - 168) / 160, -.17, .075)
            diffuse = 160 * SKIN_MIDTONE * (1 + detail[:, None]) + .1 * (rgb - light[:, None])
            # Tuck the torso's cut edge under the portrait. The portrait
            # texture includes shade under the jaw. Match it on the neck
            # and fade back into the original chest above the lapel opening.
            x, y, z = local.T
            neck = np.clip((y + .112) / .047, 0, 1) * np.clip((.10 - np.hypot(x, z)) / .025, 0, 1)
            inset = neck * np.clip((y + .080) / .04, 0, 1)
            p -= (.22 * inset)[:, None] * local[:, [0, 2]] @ bind[:3, [0, 2]].T
            # Overlap the cut under the chin when a fighter tucks the head.
            throat = np.clip((y + .092) / .021, 0, 1) * np.clip((z - .026) / .019, 0, 1)
            throat *= np.clip((.052 - abs(x)) / .024, 0, 1)
            p += throat[:, None] * (.018 * bind[:3, 1] - .003 * bind[:3, 2])
            shade = 160 * SKIN_MIDTONE * .92 + .15 * (rgb - 160)
            rgba[:, :3] = np.rint(diffuse + neck[:, None] * (shade - diffuse))
        elif key == "belt":
            rgba[:, :3] = np.clip(rgba[:, :3].mean(axis=1, keepdims=True) * 4, 0, 255)
        elif key.startswith("stripe-"):
            rgba[:, :3] = (245, 232, 213)
        if key in ("body", "jacket", "pants"):
            p, n, j, w, rgba, tri = fit_cuffs(rig, key, p, n, j, w, rgba, tri)
        yield key, *_block(p, n, rgba, j, w, tri)


def publish(name, data):
    packed = gzip.compress(data, compresslevel=6, mtime=0)
    filename = name + "-" + hashlib.sha256(packed).hexdigest()[:12] + ".gz.bin"
    (PUBLIC / filename).write_bytes(packed)
    return filename


def fit_rank_panel(v, tri):
    """Give the black panel its own edge without changing the skinned surface."""
    # The positive-X tail carries the tape. As in the legacy GLBs, the
    # last row of cloth faces ends exactly where the first panel row starts.
    below = (v["position"][:, 0] > 0) & (v["position"][:, 2] < 84.5)
    faces = tri.reshape(-1, 3).copy()
    panel = below[faces].all(axis=1)
    # Shared colors would interpolate across a whole strip of cloth. Copy
    # only the shared vertices, including normals, joints and skin weights.
    seam = np.intersect1d(faces[panel], faces[~panel])
    remap = np.arange(len(v), dtype=tri.dtype)
    remap[seam] = len(v) + np.arange(len(seam))
    faces[panel] = remap[faces[panel]]
    v = np.concatenate((v, v[seam]))
    # Alpha 254 keeps the black backing opaque and exempt from rank tint.
    v["rgba"][faces[panel]] = (18, 18, 18, 254)
    return v, faces.ravel()


def build_wardrobe(rig, inventory, *, grip_surfaces=None):
    prepare_output(DIR, dedicated=True)
    PUBLIC.mkdir(parents=True, exist_ok=True)
    stage = []
    reserved = [slot for chain in ARMS + LEGS for slot in chain[1:-1]]
    jacket = jacket_faces = pants = None
    for group in (clothing(rig), head_parts(rig)):
        for name, v, tri in group:
            tri = np.ascontiguousarray(tri, dtype="<u4").ravel()
            if name in inventory or v.dtype != VERTEX or not len(v) or not len(tri) or tri.max() >= len(v):
                raise ValueError(name)
            if v["joints"].max() > 66 or not np.allclose(v["weights"].sum(1), 1, atol=.001):
                raise ValueError(name + " joint weights")
            if np.any(np.isin(v["joints"], reserved) & (v["weights"] > 0)):
                raise ValueError(name + " uses a cloth control slot")
            # Keep the original sampling mesh for shoulder clearance and
            # framing. The cloth controls are populated after those passes.
            if name in ("body", "jacket", "pants", "belt", "hair-curly-bob", "face-original", "hair-updo-buns"):
                stage.append(v)
            if name.startswith("hair-"):
                from gi_hair import weight_hair
                v = weight_hair(name, v)
            if name in ("jacket", "body"):
                if grip_surfaces is not None:
                    grip_surfaces[name] = v
                v = v.copy()
                fit_collar(name, v["position"], v["joints"], v["weights"], tri)
            if name == "jacket":
                jacket = v
                jacket_faces = tri.reshape(-1, 3)
                sleeve_weights(rig, v["position"][:, 0], v["joints"], v["weights"])
                # Keep the initial contact solve on the original cloth. A
                # second pass fits the hand to the finished sleeve surface.
                v = jacket.copy()
                fit_upper_arms(v["position"], v["normal"], jacket_faces)
                if grip_surfaces is not None:
                    # Retain the contact surface the hand tracks were solved on.
                    grip_surfaces["upper-sleeves"] = v.copy()
                blend_shoulders(v["position"], v["normal"], v["joints"], v["weights"], jacket_faces)
                hem_weights(rig, v["position"], v["joints"], v["weights"])
                drape_sleeves(v["position"], v["normal"], jacket_faces, v["rgba"])
                fit_side_collar(v["position"], v["joints"], v["weights"], jacket_faces)
                if grip_surfaces is not None:
                    grip_surfaces["draped"] = v
            elif name == "pants":
                pants = v = v.copy()
                knee_weights(rig, v["position"], v["joints"], v["weights"])
                hip_weights(rig, v["position"], v["joints"], v["weights"])
            elif name == "body":
                # Freeze both the framing mesh and dressed contact surface
                # before smoothing the visible wrist and ankle weights.
                if grip_surfaces is not None:
                    grip_surfaces["dressed-body"] = v
                    v = v.copy()
                blend_cuff_skin(rig, v["position"], v["joints"], v["weights"])
            if name == "body" or name.startswith("face-"):
                v, tri = finish_skin(rig, name, v, tri)
            if name == "belt":
                v = v.copy()  # Preserve the framing sample.
            fit_torso(name, v["position"], v["normal"], tri)
            if name == "belt":
                v, tri = fit_rank_panel(v, tri)
            if name == "pants":
                fit_trousers(v["position"], v["normal"], v["rgba"])
            data = struct.pack("<II", len(v), len(tri)) + v.tobytes() + tri.tobytes()
            (DIR / (name + ".part")).write_bytes(data)
            inventory[name] = publish(name, data)
    if jacket is None or pants is None:
        raise ValueError("Missing gi jacket or pants")
    # The camera includes the full silhouette of both athletic roles.
    samples = np.concatenate(stage)
    pair = []
    for actor in range(2):
        v = samples.copy()
        joints = v["joints"]
        v["joints"] = np.where(joints < 65, joints + actor*65, joints + 65 + 2*actor)
        pair.append(v)
    return np.concatenate(pair), jacket, jacket_faces, pants

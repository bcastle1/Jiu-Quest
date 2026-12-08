"""Project each Fighter Creator facial-hair patch onto its own animated head surface."""
import argparse
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ATHLETES = ROOT / "public/assets/unreal-athlete"
BOX = np.array([329, 130, 199, 183])
PATCH_SCALE = 354 / 512
PATCH_ORIGIN = np.array([246, -20])
ANCHOR = np.array([0, .047, .086])


def components(glb, doc, index):
    accessor = doc["accessors"][index]
    view = doc["bufferViews"][accessor["bufferView"]]
    width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4":4, "MAT4":16}[accessor["type"]]
    dtype = {5121:"<u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[accessor["componentType"]]
    return np.frombuffer(glb, dtype=dtype, count=accessor["count"] * width,
                         offset=view.get("byteOffset", 0) + accessor.get("byteOffset", 0)).reshape((-1, width))


def glb(doc, blob):
    desc = json.dumps(doc, separators=(",", ":")).encode()
    desc += b" " * (-len(desc) % 4)
    blob += b"\0" * (-len(blob) % 4)
    return (struct.pack("<4sII", b"glTF", 2, 28 + len(desc) + len(blob))
            + struct.pack("<I4s", len(desc), b"JSON") + desc
            + struct.pack("<I4s", len(blob), b"BIN\0") + blob)


def portrait_coordinates(points, face):
    marks = face["landmarks3d"]
    eyes = (np.array(marks["leftEye"]) + marks["rightEye"]) / 2
    scale = np.clip(.104 / max(.07, eyes[1] - marks["chin"][1]), .88, 1.14)
    native = (points - ANCHOR) / scale + eyes
    portrait = next(view for view in face["views"] if view["source"]["camera"] == "portrait")
    names = [key for key in ("leftEye", "rightEye", "nose", "lipUpper", "lipLower", "chin", "leftEar", "rightEar")
             if key in portrait["landmarks"] and key in marks]
    actual = np.array([portrait["landmarks"][n] for n in names])
    known = np.array([marks[n] for n in names])
    if "projection" in portrait["source"]:
        camera = np.array(portrait["source"]["projection"])
    else:
        fitted = np.linalg.lstsq(np.column_stack((known, np.ones(len(known)))), actual, rcond=None)[0]
        camera = np.vstack((fitted.T, [0, 0, 0, 1]))

    def project(xyz):
        xyz = np.asarray(xyz)
        q = xyz @ camera[:, :3].T + camera[:, 3]
        return q[:, :2] / q[:, 2:]

    # Reconcile the camera fit with the measured lips, ears and chin. A smooth
    # local correction keeps the beard aligned with the actual portrait detail.
    landmarks = project(known)
    residual = actual - landmarks

    def basis(xy):
        delta = (xy[:, None, :] - landmarks[None, :, :]) / 65
        return np.exp(-(delta * delta).sum(axis=2) / 2)
    xy = project(native)
    xy += basis(xy) @ np.linalg.solve(basis(landmarks) + np.eye(len(names)) * .015, residual)
    return PATCH_ORIGIN + (xy + portrait["source"]["box"][:2]) * PATCH_SCALE


def build(name, face):
    src = (ATHLETES / "animated-heads" / (name + ".glb")).read_bytes()
    n = struct.unpack_from("<I", src, 12)[0]
    doc = json.loads(src[20:20+n])
    binary = src[28+n:]
    part = doc["meshes"][0]["primitives"][0]
    attrs = part["attributes"]
    pos = components(binary, doc, attrs["POSITION"])
    norm = components(binary, doc, attrs["NORMAL"])
    tex = components(binary, doc, attrs["TEXCOORD_0"])
    tri = components(binary, doc, part["indices"]).reshape((-1, 3))
    xy = portrait_coordinates(pos, face)
    uvs = (xy - BOX[:2]) / BOX[2:]
    # Keep the skin surface from the cheeks to the jaw. Behind the ears or
    # inside the mouth another surface can project onto the same portrait pixel.
    visible = ((tex[:, 1] < .876) & (pos[:, 1] < .038) & (pos[:, 2] > .042)
               & (norm[:, 2] > -.28) & (uvs[:, 0] > 0) & (uvs[:, 0] < 1)
               & (uvs[:, 1] > 0) & (uvs[:, 1] < 1))
    tri = tri[visible[tri].all(axis=1)]
    indices, remapped = np.unique(tri, return_inverse=True)
    save_geometry(name,pos[indices],norm[indices],uvs[indices],remapped)


def save_geometry(name, pos, norm, uvs, remapped):
    # Lift only the facial patch by 0.35 mm above the native skin.
    positions = (pos + norm * .00035).astype("<f4")
    normals = norm.astype("<f4")
    uv = uvs.astype("<f4")
    index = remapped.reshape(-1).astype("<u2")
    arrays = [positions, normals, uv, index]
    views, accessors, data = [], [], bytearray()
    for attr, form, kind in zip(arrays, ["VEC3", "VEC3", "VEC2", "SCALAR"], [5126, 5126, 5126, 5123]):
        data.extend(b"\0" * (-len(data) % 4))
        views.append({"buffer":0, "byteOffset":len(data), "byteLength":attr.nbytes})
        accessors.append({"bufferView":len(views)-1, "count":len(attr), "type":form, "componentType":kind})
        data.extend(attr.tobytes())
    accessors[0].update(min=positions.min(axis=0).tolist(), max=positions.max(axis=0).tolist())
    # One geometry is shared by every choice across all moves and roles.
    mesh = {"primitives":[{"attributes":{"POSITION":0,"NORMAL":1,"TEXCOORD_0":2},"indices":3}]}
    decal = {"asset":{"version":"2.0"}, "scene":0, "scenes":[{"nodes":[0]}], "nodes":[{"mesh":0}],
             "meshes":[mesh], "accessors":accessors, "bufferViews":views, "buffers":[{"byteLength":len(data)}]}
    out = ATHLETES / "facial-hair-geometry"
    out.mkdir(exist_ok=True)
    (out / (name+".glb")).write_bytes(glb(decal, data))


def classic(faces):
    src = (ROOT / 'public/animations/bjj/armbar.glb').read_bytes()
    n = struct.unpack_from("<I",src,12)[0]
    doc, blob = json.loads(src[20:20+n]), src[28+n:]
    body = next(node for node in doc["nodes"] if node.get("name") == "JQ_Attacker_Body")
    skin = doc["skins"][body["skin"]]
    bone = next(k for k,j in enumerate(skin["joints"]) if doc["nodes"][j]["name"].split("_")[-1].lower()=="head")
    inv = components(blob,doc,skin["inverseBindMatrices"])[bone].reshape(4,4).T
    primitive = doc["meshes"][body["mesh"]]["primitives"][0]
    attr = primitive["attributes"]
    def prop(key):
        return components(blob,doc,attr[key])
    xyz = prop("POSITION")
    pos = (np.column_stack((xyz,np.ones(len(xyz)))) @ inv.T)[:,:3]
    norm = prop("NORMAL") @ inv[:3,:3].T
    norm /= np.maximum(1e-6,np.linalg.norm(norm,axis=1,keepdims=True))
    weight = ((prop("JOINTS_0")==bone)*prop("WEIGHTS_0")).sum(axis=1)
    # Register the paired model's nose, mouth and chin to the same groom
    # swatch as the Creator. The paired chin sits lower on this head joint.
    guide = faces["original"]["landmarks3d"]
    eye_y = (guide["leftEye"][1]+guide["rightEye"][1])/2
    scale = np.clip(.104/max(.07,eye_y-guide["chin"][1]),.88,1.14)
    heights = [guide["chin"][1],(guide["lipUpper"][1]+guide["lipLower"][1])/2,guide["nose"][1],eye_y]
    fitted = pos.copy()
    fitted[:,1] = np.interp(pos[:,1],[-.073,-.022,.008,.052],(np.array(heights)-eye_y)*scale+.047)
    xy = portrait_coordinates(fitted, faces["original"])
    uv = (xy-BOX[:2])/BOX[2:]
    visible = (weight>.35)&(pos[:,2]>.025)&(norm[:,2]>-.25)&(pos[:,1]<.035)&((uv>=0)&(uv<=1)).all(axis=1)
    tri = components(blob,doc,primitive["indices"]).reshape(-1,3)
    chosen, remapped = np.unique(tri[visible[tri].all(axis=1)], return_inverse=True)
    save_geometry("classic",pos[chosen],norm[chosen],uv[chosen],remapped)


def native_grooms(captures, faces):
    # The native 3D face already supplies its own lighting and clean skin.
    # Reuse the Creator's actual photographed follicles without its lit
    # restoration pixels, which would carry studio shadows onto the cheek.
    from build_unreal_facial_hair import DONORS, fit_style, frontal_landmarks, groom_rgba, photographs, write_image
    source_faces = {"original", "dean", *DONORS.values()}
    raw = {name: photographs(captures, name) for name in source_faces}
    points = {name: frontal_landmarks(face) for name, face in faces.items()}
    sources = {style:groom_rgba(*raw[name],points[name],style) for style,name in DONORS.items()}
    for name in faces:
        for style in DONORS:
            if name in ("original", "dean") and style == "stubble":
                groom = groom_rgba(*raw[name],points[name],style)
            else:
                groom = fit_style(sources,points,name,style)
            alpha = groom[...,3] / 255
            write_image(ATHLETES/"facial-hair-geometry"/name/(style+".png"),
                        groom[...,:3]/np.maximum(.001,alpha[...,None]),alpha)


if __name__ == "__main__":
    faces = json.loads((ROOT/"src/unreal/athleteFaceAngles.json").read_text())["faces"]
    feminine = json.loads((ROOT/"src/unreal/feminineBodyFaces.json").read_text())
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--captures",type=Path,help="Build individual facial-hair textures from the owned source renders.")
    args = parser.parse_args()
    if args.captures:
        native_grooms(args.captures,{name:face for name,face in faces.items() if name not in feminine})
    classic(faces)
    # The shipped glTF loader supports PNG/JPEG textures.
    for groom in (ATHLETES / "facial-hair/groom").glob("*.webp"):
        Image.open(groom).save(ATHLETES / "facial-hair-geometry" / (groom.stem + ".png"), optimize=True)
    for key, face in faces.items():
        if key not in feminine:
            build(key,face)

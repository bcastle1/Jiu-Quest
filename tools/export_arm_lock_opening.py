"""Retarget the opening 80 Maya frames to JiuQuest's dressed CC0 browser athletes.

Run with Maya's mayapy and NumPy. The output contains the game's own standing
character surfaces and their fitted animation in metres. The Maya scene is
read-only; its rig and geometry are never serialized.
"""

import argparse
import copy
import json
import struct
import zlib
from pathlib import Path

import numpy as np
from maya import cmds, standalone
from maya.api import OpenMaya as om
from maya.api import OpenMayaAnim as oma


FRAMES = 80
FPS = 24
ROOT = Path(__file__).resolve().parents[1]
DIGITS = ("thumb", "index", "middle", "ring", "pinky")


def read_glb(path):
    data = path.read_bytes()
    size = struct.unpack_from("<I", data, 12)[0]
    return json.loads(data[20 : 20 + size]), data[28 + size :]


def write_glb(path, document, binary):
    binary.extend(b"\0" * (-len(binary) % 4))
    document["buffers"] = [{"byteLength": len(binary)}]
    header = json.dumps(document, separators=(",", ":")).encode("utf-8")
    header += b" " * (-len(header) % 4)
    with path.open("wb") as output:
        output.write(struct.pack("<4sII", b"glTF", 2, 28 + len(header) + len(binary)))
        output.write(struct.pack("<I4s", len(header), b"JSON") + header)
        output.write(struct.pack("<I4s", len(binary), b"BIN\0") + binary)


def source_motion(namespace):
    surface = namespace + ":model:BodyMechModelShape"
    skin = cmds.ls(cmds.listHistory(surface), type="skinCluster")[0]
    cluster = oma.MFnSkinCluster(om.MSelectionList().add(skin).getDependNode(0))
    joints, bind = {}, {}
    for path in cluster.influenceObjects():
        name = path.partialPathName().rsplit(":", 1)[-1]
        joints[name] = path
        index = cluster.indexForInfluenceObject(path)
        inverse = cmds.getAttr(f"{skin}.bindPreMatrix[{index}]")
        bind[name] = np.linalg.inv(np.asarray(inverse).reshape(4, 4).T)
    tracks = {name: [] for name in joints}
    for frame in range(1, FRAMES + 1):
        cmds.currentTime(frame)
        for name, path in joints.items():
            tracks[name].append(np.asarray(path.inclusiveMatrix()).reshape(4, 4).T)
    return bind, {name: np.asarray(track) for name, track in tracks.items()}


def rotation(matrix):
    # Isolate a proper rotation even when Maya's animated transform has scale.
    left, _, right = np.linalg.svd(matrix[:3, :3])
    if np.linalg.det(left @ right) < 0:
        left[:, -1] *= -1
    return left @ right


def quaternion(matrix):
    # Maya uses row vectors; glTF matrices in this exporter use column vectors.
    affine = np.eye(4)
    affine[:3, :3] = matrix
    value = om.MTransformationMatrix(om.MMatrix(affine.T.ravel().tolist())).rotation(asQuaternion=True)
    return np.array([value.x, value.y, value.z, value.w])


def node_matrix(node):
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    result = np.asarray(om.MQuaternion(x, y, z, w).asMatrix()).reshape(4, 4).T.copy()
    result[:3, :3] *= node.get("scale", [1, 1, 1])
    result[:3, 3] = node.get("translation", [0, 0, 0])
    return result


def basis(direction, reference):
    along = direction / np.linalg.norm(direction)
    across = np.cross(along, reference)
    across /= np.linalg.norm(across)
    return np.column_stack([along, across, np.cross(along, across)])


def links():
    table = {
        "pelvis": "Root_M",
        "spine_01": "Spine1_M",
        "spine_02": "Spine1_M",
        "spine_03": "Chest_M",
        "neck_01": "Neck_M",
        "Head": "Head_M",
    }
    limbs = {"clavicle": "Scapula", "upperarm": "Shoulder", "lowerarm": "Elbow", "hand": "Wrist",
             "thigh": "Hip", "calf": "Knee", "foot": "Ankle", "ball": "Toes"}
    for side in ("l", "r"):
        for name, joint in limbs.items():
            table[f"{name}_{side}"] = f"{joint}_{side.upper()}"
        for digit in DIGITS:
            for segment in range(1, 4):
                table[f"{digit}_{segment:02}_{side}"] = f"{digit.title()}Finger{segment}_{side.upper()}"
    return table


def align_rest_limb(target, bind, target_rest, mapping):
    # The game's rest arms extend horizontally; the animation rig's arms rest
    # at its sides. Match bone direction and palm plane before transferring motion.
    parts = target.split("_")
    if parts[-1] not in ("l", "r"):
        return np.eye(3)
    side = parts[-1]
    finger = parts[0] in DIGITS
    if finger:
        segment = int(parts[1])
        next_name = f"{parts[0]}_{segment + 1:02}_{side}" if segment < 3 else None
    else:
        child = {"clavicle": "upperarm", "upperarm": "lowerarm", "lowerarm": "hand",
                 "hand": "middle_01", "thigh": "calf", "calf": "foot", "foot": "ball"}.get(parts[0])
        next_name = f"{child}_{side}" if child else None
    if not next_name and not finger:
        return np.eye(3)

    def frame(points):
        def point(name):
            return points[name][:3, 3]
        if next_name:
            direction = point(next_name) - point(target)
        else:
            direction = point(target) - point(f"{parts[0]}_02_{side}")
        ref = np.array([0, 0, 1.0])
        if finger or parts[0] == "hand":
            ref = point(f"index_01_{side}") - point(f"pinky_01_{side}")
        elif parts[0] == "foot":
            ref = np.array([1.0, 0, 0])
        return basis(direction, ref)

    source_rest = {joint: bind[source] for joint, source in mapping.items()}
    return frame(source_rest) @ frame(target_rest).T


class OpeningAsset:
    def __init__(self, template):
        self.original, self.original_bin = read_glb(template)
        self.doc = {"asset": {"version": "2.0", "generator": "JiuQuest opening-pose retarget"},
                    "scene": 0, "scenes": [{"name": "Straight Arm Lock opening", "nodes": []}]}
        for key in ("nodes", "meshes", "skins", "materials", "accessors", "bufferViews", "images", "textures"):
            self.doc[key] = []
        self.binary = bytearray()
        self.copied = {"accessors": {}, "bufferViews": {}, "images": {}, "textures": {}}
        self.doc["samplers"] = self.original["samplers"]
        self.animation = {"name": "Opening", "channels": [], "samplers": []}
        self.doc["animations"] = [self.animation]
        self.time = self.track_data(np.arange(FRAMES, dtype=np.float32) / FPS, "SCALAR")
        self.hair_surfaces = {}
        self.hair_texture = None

    def original_array(self, index):
        accessor = self.original["accessors"][index]
        view = self.original["bufferViews"][accessor["bufferView"]]
        dtype = np.dtype({5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[accessor["componentType"]])
        columns = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[accessor["type"]]
        offset = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        return np.ndarray((accessor["count"], columns), dtype, self.original_bin, offset,
                          (view.get("byteStride", columns * dtype.itemsize), dtype.itemsize))

    def mesh_data(self, values, kind, component, dtype):
        array = np.ascontiguousarray(values, dtype=dtype)
        bounds = {}
        if kind == "VEC3":
            bounds = {"min": array.min(0).tolist(), "max": array.max(0).tolist()}
        return self.add("accessors", {"bufferView": self.view(array.tobytes()), "componentType": component,
                                      "count": len(array), "type": kind, **bounds})

    def hair_material(self, role):
        if self.hair_texture is None:
            # Fine, low-contrast directional strands in a wraparound scalp texture.
            width, height = 384, 192
            y, x = np.mgrid[0:height, 0:width]
            u, v = x / width, y / height
            rng = np.random.default_rng(1701)
            direction = u + .035 * np.sin(2*np.pi*(u + .6*v)) + .13*v
            strands = (np.sin(2*np.pi*(107*direction + 1.1*np.sin(4*np.pi*v))) +
                       .55*np.sin(2*np.pi*173*direction))
            tone = 57 + 4.8*strands + rng.normal(0, 4.1, (height, width))
            rgb = np.clip(tone[:, :, None] * [1.00, .89, .80], 0, 255).astype("uint8")
            def chunk(name, payload):
                return (struct.pack(">I", len(payload)) + name + payload +
                        struct.pack(">I", zlib.crc32(name+payload) & 0xffffffff))
            png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", width,height,8,2,0,0,0))
                   + chunk(b"IDAT", zlib.compress(b"".join(b"\0"+row.tobytes() for row in rgb), 9)) + chunk(b"IEND", b""))
            image = self.add("images", {"bufferView": self.view(png), "mimeType": "image/png", "name": "Short hair weave"})
            self.hair_texture = self.add("textures", {"source": image})
        return self.add("materials", {"name": role+"Hair", "pbrMetallicRoughness": {
            "baseColorFactor": [.78, .72, .65, 1], "baseColorTexture": {"index": self.hair_texture},
            "metallicFactor": 0, "roughnessFactor": .91}})

    def cropped_hair(self, style, head_index):
        if style in self.hair_surfaces:
            return self.hair_surfaces[style]
        body = next(n for n in self.original["nodes"] if n["name"] == "JQ_Defender_Body")
        primitive = self.original["meshes"][body["mesh"]]["primitives"][0]
        points = self.original_array(primitive["attributes"]["POSITION"])
        normals = self.original_array(primitive["attributes"]["NORMAL"])
        triangles = self.original_array(primitive["indices"]).reshape(-1, 3)
        # Shared CC0 athlete bind coordinates. Cut a naturally receding hairline
        # around the forehead, temples, tops of the ears and nape of the neck.
        angle = np.arctan2(points[:, 0] / .080, (points[:, 2]+.344) / .102)
        hairline = np.interp(abs(angle), [0,.39,.77,1.06,1.31,1.62,1.89,2.17,2.57,np.pi],
                             [1.661,1.664,1.651,1.643,1.631,1.637,1.631,1.601,1.577,1.572])
        signed = points[:, 1] - hairline
        vertices = np.column_stack([points, normals, signed])
        result, faces, lookup = [], [], {}
        def vertex(value):
            pos, norm, margin = value[:3], value[3:6], value[6]
            key = tuple(np.round(pos, 6))
            if key not in lookup:
                norm = norm / max(np.linalg.norm(norm), 1e-7)
                t = np.clip(margin / .038, 0, 1)
                fullness = .005 if style == "Crew" else .012 + .004*np.clip((pos[2]+.34)/.09, 0, 1)
                outer = pos + norm * (.0012 + fullness * t * (2-t))
                uv = [np.arctan2(pos[0]/.08, (pos[2]+.344)/.102)/(2*np.pi)+.5, (1.748-pos[1])/.204]
                lookup[key] = len(result)
                result.append((outer, norm, uv))
            return lookup[key]
        for tri in triangles:
            pts = vertices[tri]
            if pts[:, 6].max() <= 0 or np.abs(pts[:,0]).max() > .105 or pts[:,2].max() > -.205:
                continue
            polygon = []
            for a, b in zip(pts, np.roll(pts, -1, axis=0)):
                if a[6] >= 0:
                    polygon.append(vertex(a))
                if (a[6] > 0) != (b[6] > 0):
                    polygon.append(vertex(a + (b-a)*(a[6]/(a[6]-b[6]))))
            for i in range(1, len(polygon)-1):
                face = [polygon[0], polygon[i], polygon[i+1]]
                # Duplicate UVs across the cylinder seam without a stripe.
                if np.ptp([result[j][2][0] for j in face]) > .5:
                    for k, vi in enumerate(face):
                        pos, norm, uv = result[vi]
                        if uv[0] < .5:
                            face[k] = len(result)
                            result.append((pos, norm, [uv[0]+1, uv[1]]))
                faces.append(face)
        positions, normal, uv = zip(*result)
        weights = np.zeros((len(result), 4)); weights[:,0] = 1
        joints = np.zeros((len(result), 4)); joints[:,0] = head_index
        attrs = {"POSITION": self.mesh_data(positions,"VEC3",5126,"<f4"),
                 "NORMAL": self.mesh_data(normal,"VEC3",5126,"<f4"),
                 "TEXCOORD_0": self.mesh_data(uv,"VEC2",5126,"<f4"),
                 "WEIGHTS_0": self.mesh_data(weights,"VEC4",5126,"<f4"),
                 "JOINTS_0": self.mesh_data(joints,"VEC4",5121,"u1")}
        index = self.mesh_data(np.ravel(faces), "SCALAR", 5123, "<u2")
        self.hair_surfaces[style] = (attrs, index)
        return attrs, index

    def add(self, key, item):
        collection = self.doc[key]
        collection.append(item)
        return len(collection) - 1

    def view(self, data, attrs=None):
        self.binary.extend(b"\0" * (-len(self.binary) % 4))
        view = dict(attrs or {}, buffer=0, byteOffset=len(self.binary), byteLength=len(data))
        self.binary.extend(data)
        return self.add("bufferViews", view)

    def copy_resource(self, key, index):
        cache = self.copied[key]
        if index in cache:
            return cache[index]
        src = self.original[key][index]
        obj = copy.deepcopy(src)
        if key == "bufferViews":
            start = src.get("byteOffset", 0)
            raw = self.original_bin[start : start + src["byteLength"]]
            result = self.view(raw, obj)
        else:
            if key in ("images", "accessors"):
                obj["bufferView"] = self.copy_resource("bufferViews", obj["bufferView"])
            elif key == "textures":
                obj["source"] = self.copy_resource("images", obj["source"])
            result = self.add(key, obj)
        cache[index] = result
        return result

    def track_data(self, values, shape):
        array = np.ascontiguousarray(values, dtype="<f4")
        bounds = {"min": [float(array.min())], "max": [float(array.max())]} if shape == "SCALAR" else {}
        return self.add("accessors", {"bufferView": self.view(array.tobytes()), "componentType": 5126,
                                       "count": len(array), "type": shape, **bounds})

    def channel(self, node, path, values):
        self.doc["nodes"][node][path] = values[0].tolist()
        if np.max(np.abs(values - values[0])) < 1e-6:
            return
        kind = "VEC4" if path == "rotation" else "VEC3"
        sampler = len(self.animation["samplers"])
        self.animation["samplers"].append({"input": self.time, "output": self.track_data(values, kind)})
        self.animation["channels"].append({"sampler": sampler, "target": {"node": node, "path": path}})

    def material(self, index, role):
        mat = copy.deepcopy(self.original["materials"][index])
        suffix = mat["name"].split("_")[2]
        suffix = {"GiTop": "Gi", "Skin": "Skin"}.get(suffix, suffix)
        mat["name"] = role + suffix
        # Colour against a neutral diffuse fabric map, keeping the normal,
        # roughness, eye and face textures from the standing-stance model.
        navy = [0.027, 0.055, 0.11]
        cotton = [0.91, 0.90, 0.86]
        colors = {"Gi": cotton if role == "Upper" else navy,
                  "GiPants": cotton if role == "Upper" else navy,
                  "Belt": [0.025, 0.018, 0.012], "BeltStripe": [0.55, 0.10, 0.085],
                  "Hair": [0.10, 0.072, 0.052], "Brows": [0.06, 0.035, 0.021],
                  "Skin": [0.54, 0.33, 0.22] if role == "Upper" else [1, 0.90, 0.82]}
        if suffix in colors:
            mat["pbrMetallicRoughness"]["baseColorFactor"] = [*colors[suffix], 1]
        mat.pop("extensions", None)
        def textures(value):
            if isinstance(value, dict):
                for key, item in value.items():
                    if key.endswith("Texture") and isinstance(item, dict):
                        item["index"] = self.copy_resource("textures", item["index"])
                    else:
                        textures(item)
        textures(mat)
        return self.add("materials", mat)

    def athlete(self, role, motion, upper):
        bind, animated = motion
        ref = self.original
        skin = next(s for s in ref["skins"] if s["name"] == "JQ_Defender_Rig")
        skin_index = ref["skins"].index(skin)
        original_nodes = skin["joints"]
        joint_name = {i: ref["nodes"][i]["name"] for i in original_nodes}
        parent = {joint_name[c]: joint_name[p] for p in original_nodes for c in ref["nodes"][p].get("children", [])
                  if c in joint_name}
        indices = {name: self.add("nodes", {"name": f"{role}_{name}"}) for name in joint_name.values()}
        for child, par in parent.items():
            self.doc["nodes"][indices[par]].setdefault("children", []).append(indices[child])
        roots = self.doc["scenes"][0]["nodes"]
        roots.append(indices["root"])
        inverse_index = skin["inverseBindMatrices"]
        acc = ref["accessors"][inverse_index]
        view = ref["bufferViews"][acc["bufferView"]]
        offsets = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        inv = np.frombuffer(self.original_bin, "<f4", count=len(original_nodes)*16, offset=offsets)
        world = np.linalg.inv(inv.astype(float).reshape(-1, 4, 4).transpose(0, 2, 1))
        original_root = next(i for i in original_nodes if joint_name[i] == "root")
        actor_transform = world[original_nodes.index(original_root)] @ np.linalg.inv(node_matrix(ref["nodes"][original_root]))
        rest = {joint_name[i]: np.linalg.inv(actor_transform) @ m for i, m in zip(original_nodes, world)}
        self.animate(role, bind, animated, rest, parent, indices, upper)
        output_skin = self.add("skins", {"name": role, "joints": [indices[joint_name[i]] for i in original_nodes],
                               "inverseBindMatrices": self.copy_resource("accessors", inverse_index)})

        mats = {}
        for source_node in ref["nodes"]:
            if source_node.get("skin") != skin_index or "mesh" not in source_node:
                continue
            name = source_node["name"].removeprefix("JQ_Defender_")
            if name.startswith("Hair"):
                continue
            mesh = copy.deepcopy(ref["meshes"][source_node["mesh"]])
            node_name = role + name.removeprefix("Hair")
            mesh["name"] = node_name
            for primitive in mesh["primitives"]:
                primitive["attributes"] = {k: self.copy_resource("accessors", v) for k, v in primitive["attributes"].items()}
                primitive["indices"] = self.copy_resource("accessors", primitive["indices"])
                material = primitive["material"]
                if material not in mats:
                    mats[material] = self.material(material, role)
                primitive["material"] = mats[material]
            roots.append(self.add("nodes", {"name": node_name, "skin": output_skin, "mesh": self.add("meshes", mesh)}))
        hair = self.hair_material(role)
        for style in ("Crew", "Slick"):
            attrs, index = self.cropped_hair(style, list(joint_name.values()).index("Head"))
            name = role + style
            mesh = {"name": name, "primitives": [{"attributes": attrs, "indices": index, "material": hair}]}
            roots.append(self.add("nodes", {"name": name, "skin": output_skin, "mesh": self.add("meshes", mesh)}))

    def animate(self, role, bind, tracks, rest, parent, nodes, upper):
        mapping = links()
        scale = ((rest["Head"][1, 3] - rest["foot_l"][1, 3]) /
                 (bind["Head_M"][1, 3] - bind["Ankle_L"][1, 3]))
        target = {}
        for bone, source in mapping.items():
            rest_delta = rotation(bind[source]).T @ align_rest_limb(bone, bind, rest, mapping) @ rotation(rest[bone])
            matrices = np.tile(np.eye(4), (FRAMES, 1, 1))
            for i, pose in enumerate(tracks[source]):
                matrices[i, :3, :3] = rotation(pose) @ rest_delta
            points = tracks[source][:, :3, 3]
            if bone == "spine_01":
                points = tracks["Root_M"][:, :3, 3] * .40 + points * .60
            matrices[:, :3, 3] = (points - [0.4, 0, 2.8]) * scale
            target[bone] = matrices
        if role == "Lower":
            # The source actors wear no outer jacket. Account for the thickness
            # of the game's dressed chest, so the lower fingers lie on its front.
            upper_bind, upper_pose = upper
            facing = np.array([rotation(m) @ rotation(upper_bind["Chest_M"]).T @ [0,0,1]
                               for m in upper_pose["Chest_M"]])
            chest = (upper_pose["Chest_M"][:, :3, 3] - [0.4,0,2.8]) * scale
            for side in ("l","r"):
                fingers = [n for n in target if n.split("_")[0] in DIGITS and n.endswith("_"+side)]
                distances = [((target[n][:,:3,3]-chest)*facing).sum(axis=1) for n in fingers]
                clearance = np.clip(.133 - np.min(distances, axis=0), 0, .080)
                displacement = facing * clearance[:,None]
                for n in [*fingers, "hand_"+side]:
                    target[n][:,:3,3] += displacement
                target["lowerarm_"+side][:,:3,3] += .18 * displacement
        target["root"] = np.tile(np.eye(4), (FRAMES, 1, 1))
        for name, node in nodes.items():
            par = parent.get(name)
            if name in target:
                local = np.linalg.inv(target[par]) @ target[name] if par else target[name]
            else:
                # End sites retain their bind offset under the fitted hand or foot.
                local = np.repeat((np.linalg.inv(rest[par]) @ rest[name])[None, ...], FRAMES, axis=0)
            rotations = np.array([quaternion(rotation(m)) for m in local])
            for i in range(1, len(rotations)):
                if rotations[i-1] @ rotations[i] < 0:
                    rotations[i] *= -1
            self.channel(node, "translation", local[:, :3, 3])
            self.channel(node, "rotation", rotations)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scene", type=Path, help="revised Maya animation source")
    parser.add_argument("output", type=Path, help="destination GLB")
    parser.add_argument("--athletes", type=Path, default=ROOT / "public/animations/bjj/standing_stance.glb")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".glb" or args.output.resolve() in {args.scene.resolve(), args.athletes.resolve()}:
        parser.error("Choose a destination GLB separate from the source scene and athletes.")
    standalone.initialize(name="python")
    cmds.file(str(args.scene.resolve()), open=True, force=True, ignoreVersion=True, executeScriptNodes=False)
    cmds.evaluationManager(mode="off")
    asset = OpeningAsset(args.athletes)
    upper = source_motion("BodyMechanic_Rig2")
    asset.athlete("Upper", upper, upper)
    asset.athlete("Lower", source_motion("BodyMechanic_Rig1"), upper)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    write_glb(args.output, asset.doc, asset.binary)


if __name__ == "__main__":
    main()

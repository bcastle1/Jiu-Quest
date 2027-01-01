"""Pack the baked JiuQuest armbar for the Unreal procedural mesh (NumPy + Pillow)."""

import io
import json
import struct
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image
from render_storage import prepare_output


ROOT = Path(__file__).resolve().parents[1]
FRAMES = 321
FPS = 24
AXES = [0, 2, 1]  # glTF metres (Y up) to Unreal centimetres (Z up)
VERTEX = np.dtype([
    ("position", "<f4", 3), ("normal", "<f4", 3), ("rgba", "u1", 4),
    ("joints", "<u2", 4), ("weights", "<f4", 4),
])


class Armbar:
    """Read the tightly packed GLB produced by export_armbar.py."""

    def __init__(self, path):
        raw = path.read_bytes()
        magic, version, length, size, tag = struct.unpack_from("<4sIII4s", raw)
        if (magic, version, length, tag) != (b"glTF", 2, len(raw), b"JSON"):
            raise ValueError("Expected a GLB 2.0 armbar")
        self.doc = json.loads(raw[20:20 + size])
        self.data = memoryview(raw)[28 + size:]

    def view(self, index):
        view = self.doc["bufferViews"][index]
        if "byteStride" in view or view["buffer"] != 0:
            raise ValueError("Expected contiguous embedded buffer views")
        start = view.get("byteOffset", 0)
        return self.data[start:start + view["byteLength"]]

    def array(self, index):
        info = self.doc["accessors"][index]
        dtype = {5121: "u1", 5123: "<u2", 5125: "<u4", 5126: "<f4"}[info["componentType"]]
        width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[info["type"]]
        result = np.frombuffer(self.view(info["bufferView"]), dtype,
                               info["count"] * width, info.get("byteOffset", 0))
        if not np.isfinite(result).all() or info.get("normalized") or "sparse" in info:
            raise ValueError(f"Invalid or unsupported accessor {index}")
        return result.reshape(-1, width)

    @lru_cache(maxsize=8)
    def image(self, index):
        data = self.view(self.doc["images"][index]["bufferView"])
        with Image.open(io.BytesIO(data)) as image:
            return np.asarray(image.convert("RGBA"))

    def colors(self, primitive, count):
        material = self.doc["materials"][primitive["material"]]["pbrMetallicRoughness"]
        linear = np.ones((count, 4))
        if "baseColorTexture" in material:
            info = material["baseColorTexture"]
            texture = self.doc["textures"][info["index"]]
            pixels = self.image(texture["source"])
            sampler = self.doc["samplers"][texture["sampler"]] if "sampler" in texture else {}
            uv = self.array(primitive["attributes"][f"TEXCOORD_{info.get('texCoord', 0)}"])
            # glTF and Pillow both start at the top left. Filter in linear space.
            height, width = pixels.shape[:2]
            st = uv * [width, height] - 0.5
            start = np.floor(st).astype(int)
            u, v = (st - start).T
            linear.fill(0)
            for dx, sx in enumerate((1 - u, u)):
                for dy, sy in enumerate((1 - v, v)):
                    x, y = (start + [dx, dy]).T
                    x = x.clip(0, width - 1) if sampler.get("wrapS") == 33071 else x % width
                    y = y.clip(0, height - 1) if sampler.get("wrapT") == 33071 else y % height
                    texel = pixels[y, x] / 255.0
                    rgb = texel[:, :3]
                    texel[:, :3] = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
                    linear += texel * (sx * sy)[:, None]
        linear *= material.get("baseColorFactor", [1, 1, 1, 1])
        rgb = linear[:, :3]
        linear[:, :3] = np.where(rgb <= 0.0031308, 12.92 * rgb, 1.055 * rgb ** (1 / 2.4) - 0.055)
        return np.rint(255 * linear.clip(0, 1)).astype("u1")

    def geometry(self):
        sizes = [len(skin["joints"]) for skin in self.doc["skins"]]
        offsets = np.cumsum([0] + sizes)
        vertices, indices = [], []
        base = 0
        for node in self.doc["nodes"]:
            if "mesh" not in node:
                continue
            skin = node["skin"]
            for primitive in self.doc["meshes"][node["mesh"]]["primitives"]:
                attr = primitive["attributes"]
                positions = self.array(attr["POSITION"])
                joints = self.array(attr["JOINTS_0"])
                weights = self.array(attr["WEIGHTS_0"])
                triangles = self.array(primitive["indices"]).ravel().astype("<u4")
                if primitive.get("mode", 4) != 4 or len(triangles) % 3 or triangles.max() >= len(positions):
                    raise ValueError(f"Invalid triangles on {node['name']}")
                if joints.max() >= sizes[skin] or weights.min() < 0:
                    raise ValueError(f"Invalid skin on {node['name']}")
                np.testing.assert_allclose(weights.sum(axis=1), 1, atol=1e-5)
                block = np.empty(len(positions), dtype=VERTEX)
                block["position"] = positions[:, AXES] * 100
                block["normal"] = self.array(attr["NORMAL"])[:, AXES]
                block["rgba"] = self.colors(primitive, len(block))
                block["joints"] = joints + offsets[skin]
                block["weights"] = weights
                vertices.append(block)
                indices.append(triangles + base)
                base += len(block)
        return np.concatenate(vertices), np.concatenate(indices)

    def palette(self):
        animation, = self.doc["animations"]
        tracks = {}
        for channel in animation["channels"]:
            sampler = animation["samplers"][channel["sampler"]]
            target = channel["target"]
            times = self.array(sampler["input"]).ravel()
            np.testing.assert_allclose(times, np.arange(FRAMES) / FPS, atol=1e-6)
            if target["path"] not in ("translation", "rotation") or sampler.get("interpolation", "LINEAR") != "LINEAR":
                raise ValueError("Expected baked linear rotation and translation tracks")
            tracks[target["node"], target["path"]] = self.array(sampler["output"])

        world = np.zeros((FRAMES, len(self.doc["nodes"]), 4, 4))

        def visit(i, parent):
            node = self.doc["nodes"][i]
            if "matrix" in node or "scale" in node:
                raise ValueError("Expected rigid joint transforms")
            q = tracks.get((i, "rotation"), node.get("rotation", [0, 0, 0, 1]))
            q = np.asarray(q, dtype=np.float64)
            x, y, z, w = (q / np.linalg.norm(q, axis=-1, keepdims=True)).T
            local = np.tile(np.eye(4), (FRAMES, 1, 1))
            local[:, :3, 0] = np.array([1 - 2*(y*y + z*z), 2*(x*y + w*z), 2*(x*z - w*y)]).T
            local[:, :3, 1] = np.array([2*(x*y - w*z), 1 - 2*(x*x + z*z), 2*(y*z + w*x)]).T
            local[:, :3, 2] = np.array([2*(x*z + w*y), 2*(y*z - w*x), 1 - 2*(x*x + y*y)]).T
            local[:, :3, 3] = tracks.get((i, "translation"), node.get("translation", [0, 0, 0]))
            world[:, i] = parent @ local
            for child in node.get("children", []):
                visit(child, world[:, i])

        for root in self.doc["scenes"][self.doc["scene"]]["nodes"]:
            visit(root, np.eye(4))
        palettes = []
        for skin in self.doc["skins"]:
            # Inverse bind matrices are column-major in glTF.
            inverse = self.array(skin["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
            palettes.append(world[:, skin["joints"]] @ inverse)
        # Change basis on both sides so the shader input and output use UE axes.
        mats = np.concatenate(palettes, axis=1)[:, :, AXES, :][..., [0, 2, 1, 3]]
        mats[..., 3] *= 100
        if not np.isfinite(mats).all():
            raise ValueError("Invalid skinning matrices")
        np.testing.assert_allclose(np.linalg.det(mats[..., :3]), 1, atol=1e-5)
        return mats.astype("<f4")


def main():
    asset = Armbar(ROOT / "Local/armbar.glb")
    vertices, indices = asset.geometry()
    palette = asset.palette()
    output = ROOT / "Content/Playback/armbar.bin"
    prepare_output(output.parent, dedicated=True)
    with output.open("wb") as stream:
        stream.write(struct.pack("<4sIIfIII", b"JQAB", 1, FRAMES, FPS,
                                 len(vertices), len(indices), palette.shape[1]))
        for block in (vertices, indices, palette):
            stream.write(block.tobytes(order="C"))
    print(f"Wrote {output} ({output.stat().st_size:,} bytes, {len(vertices):,} vertices, "
          f"{len(indices) // 3:,} triangles, {palette.shape[1]} bones, {FRAMES} frames at {FPS} fps)")


if __name__ == "__main__":
    main()

"""Read game-sized native MetaHuman faces, their eyes, UVs, groom cards and unlit skin from Unreal.

Run the editor with -EnablePlugins=GeometryScripting -Unattended -run=pythonscript -script=<this file>.
Use -nullrhi for heads/cards/eyes and -AllowCommandletRendering for the skin texture copy.
JIUQUEST_COSMETIC_MODE is heads, cards, eyes or skin. JIUQUEST_COSMETIC_OUT is a local staging folder.
JIUQUEST_NATIVE_ROOT points to ClaudeLook. JIUQUEST_COSMETIC_FACES optionally selects comma-separated IDs.
The exporter reads character assets and creates temporary preview objects. It does not save engine assets.
"""

import gc
import json
import os
from pathlib import Path

import unreal as u

OUT = Path(os.environ["JIUQUEST_COSMETIC_OUT"])
NATIVE = Path(os.environ["JIUQUEST_NATIVE_ROOT"])
MODE = os.environ["JIUQUEST_COSMETIC_MODE"]
SAVED = {
    "original": "/Game/HumanGiRuntime_20261110_180508/AthleteGi/Face/SKM_MHC_GiRuntimeInput_20261110_180508_FaceMesh",
    "dean": "/Game/AthleticFit_20261117/V2/SK_dean_face_AthleticV2",
}
PRESETS = json.loads((NATIVE / "out/roster-audit-20261205/faces.json").read_bytes())[
    "faces"
]
STYLES = {
    id.lower(): row["grooms"]["Hair"].split(".")[-1] for id, row in PRESETS.items()
}
STYLES.update(original="Hair_S_SideSweptFringe", dean="Hair_S_CoilBuzzCut")
IDS = os.getenv("JIUQUEST_COSMETIC_FACES", ",".join(STYLES)).split(",")
assert MODE in ("heads", "cards", "eyes", "skin") and set(IDS) <= set(STYLES)


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part")
    tmp.write_text(json.dumps(data, separators=(",", ":")), encoding="utf8")
    tmp.replace(path)


def xyz(p):
    return [p.x, p.y, p.z]


def api(cls, name):
    # Acronym capitalization changed between the reflected API and Python for GetNumVertexIDs.
    return getattr(
        cls, next(key for key in dir(cls) if key.replace("_", "").lower() == name)
    )


def engine_mesh(asset, level, static):
    dynamic = u.DynamicMesh()
    lod = u.GeometryScriptMeshReadLOD()
    lod.lod_index = level
    lod.lod_type = u.GeometryScriptLODType.SOURCE_MODEL
    options = u.GeometryScriptCopyMeshFromAssetOptions()
    copy = (
        u.GeometryScript_AssetUtils.copy_mesh_from_static_mesh
        if static
        else u.GeometryScript_AssetUtils.copy_mesh_from_skeletal_mesh
    )
    _, status = copy(asset, dynamic, options, lod)
    q = u.GeometryScript_MeshQueries
    nv = api(q, "getnumvertexids")(dynamic)
    nt = api(q, "getnumtriangleids")(dynamic)
    if nv < 3 or nt < 1:
        raise ValueError((asset.get_path_name(), level, status))
    uv = api(q, "gettriangleuvs")
    vertices = [xyz(q.get_vertex_position(dynamic, k)[0]) for k in range(nv)]
    faces = []
    uvs = []
    materials = []
    for k in range(nt):
        tri, valid = q.get_triangle_indices(dynamic, k)
        if not valid:
            continue
        entry = uv(dynamic, 0, k)
        if not entry[-1]:
            raise ValueError("Missing native UVs")
        faces.append(xyz(tri))
        uvs.append([[p.x, p.y] for p in entry[:3]])
        if not static:
            materials.append(
                u.GeometryScript_Materials.get_triangle_material_id(dynamic, k)[0]
            )
    if static:
        return {"vertices": vertices, "faces": faces, "uvs": uvs}
    bones = u.GeometryScript_BoneWeights.get_all_bones_info(dynamic)[1]
    joints = {
        str(b.name): xyz(b.world_transform.translation)
        for b in bones
        if str(b.name).startswith("FACIAL_")
        or str(b.name) in ("head", "neck_01", "neck_02")
    }
    return {
        "vertices": vertices,
        "triangles": faces,
        "uvs": uvs,
        "materialIds": materials,
        "joints": joints,
        "lod": level,
        "meshName": asset.get_path_name(),
    }


def texture_source(texture, path):
    if path.is_file():
        return
    task = u.AssetExportTask()
    task.object = texture
    task.filename = str(path)
    task.automated = True
    task.prompt = False
    task.replace_identical = True
    task.exporter = u.TextureExporterTGA()
    if not u.Exporter.run_asset_export_task(task) or not path.is_file():
        raise ValueError("Could not read " + texture.get_path_name())


def read_groom(style):
    raw = OUT / "groom-raw"
    raw.mkdir(parents=True, exist_ok=True)
    folder = "/MetaHumanCharacter/Optional/Grooms/GroomAssets/Hair/" + style + "/"
    groom = u.load_asset(folder + style)
    groups = []
    for c in groom.get_editor_property("hair_groups_cards"):
        if c.get_editor_property("lod_index") != 2:
            continue
        mesh = c.get_editor_property("imported_mesh")
        if not mesh:
            continue
        tex = c.get_editor_property("textures")
        layout = str(tex.get_editor_property("layout"))
        textures = []
        for t in tex.get_editor_property("textures"):
            textures.append(t.get_name() if t else None)
            if t:
                texture_source(t, raw / (t.get_name() + ".tga"))
        groups.append(
            {
                "group": c.get_editor_property("group_index"),
                "layout": layout,
                "textures": textures,
                "mesh": engine_mesh(mesh, 0, True),
            }
        )
    extras = {}
    # Some native styles layer cards over a separately authored scalp in the skin's UVs.
    scalp = folder + style + "_baked"
    asset_files = (
        Path(u.Paths.engine_plugins_dir()) / "MetaHuman/MetaHumanCharacter/Content"
    )
    package_file = asset_files / (
        scalp.removeprefix("/MetaHumanCharacter/") + ".uasset"
    )
    if package_file.is_file():
        t = u.load_asset(scalp)
        name = t.get_name()
        texture_source(t, raw / (name + ".tga"))
        extras[name] = ["Texture2D", name]
    elif not groups:
        raise ValueError("Missing native scalp texture " + style)
    save(raw / (style + ".json"), {"groups": groups, "extras": extras})


def read_skin(id, mats):
    folder = OUT / "native-skin"
    folder.mkdir(parents=True, exist_ok=True)
    mat = next(m for m in mats if m and "skin" in m.get_name().lower())
    if id in SAVED:
        target = u.MaterialEditingLibrary.get_material_instance_texture_parameter_value(
            mat, "Basecolor Baked"
        )
        assert target and "placeholder" not in target.get_path_name().lower()
        texture_source(target, folder / (id + ".tga"))
    else:
        target = mat.get_texture_parameter_value("Basecolor")
        assert target and "T_Face_Editable_Basecolor" in target.get_path_name()
        # Editable Creator textures exist only on the rendering device and lack an import-source image.
        # Copy unlit sampled RGB through an sRGB target. Lighting and camera are not involved.
        lib = u.RenderingLibrary
        v = u.Vector2D
        world = u.get_editor_subsystem(u.UnrealEditorSubsystem).get_editor_world()
        rt = lib.create_render_target2d(
            world,
            1024,
            1024,
            u.TextureRenderTargetFormat.RTF_RGBA8_SRGB,
            u.LinearColor(0, 0, 0, 1),
        )
        canvas, size, context = lib.begin_draw_canvas_to_render_target(world, rt)
        canvas.draw_texture(
            target,
            v(0, 0),
            size,
            v(0, 0),
            v(1, 1),
            u.LinearColor(1, 1, 1, 1),
            u.BlendMode.BLEND_OPAQUE,
            0,
            v(0, 0),
        )
        lib.end_draw_canvas_to_render_target(world, context)
        lib.export_render_target(world, rt, str(folder), id + ".png")
        lib.release_render_target2d(rt)
        assert (folder / (id + ".png")).is_file()
    save(
        folder / (id + "-source.json"),
        {
            "face": id,
            "texture": target.get_path_name(),
            "material": mat.get_path_name(),
        },
    )


def read_eyes(id, mats):
    folder = OUT / "native-eyes"
    folder.mkdir(parents=True, exist_ok=True)
    rows = {}
    for material in mats:
        if not material:
            continue
        name = material.get_name().lower()
        side = next(
            (
                s
                for s in ("left", "right")
                if "eye_" + s in name or "eye" + s[0] + "_baked" in name
            ),
            None,
        )
        if not side or side in rows:
            continue
        lib = u.MaterialEditingLibrary
        dynamic = isinstance(material, u.MaterialInstanceDynamic)
        row = {"textures": {}, "colors": {}, "scalars": {}}
        for n in lib.get_texture_parameter_names(material):
            if str(n).lower() not in (
                "iris",
                "sclera basecolor",
                "sclera basecolor baked",
                "iris basecolor baked",
            ):
                continue
            tex = (
                material.get_texture_parameter_value(n)
                if dynamic
                else lib.get_material_instance_texture_parameter_value(material, n)
            )
            if (
                tex
                and "placeholder" not in tex.get_path_name().lower()
                and not tex.get_path_name().startswith("/Engine/Transient")
            ):
                prefix = id + "-" if str(n).lower().endswith(" baked") else ""
                texname = prefix + tex.get_name()
                texture_source(tex, folder / (texname + ".tga"))
                row["textures"][str(n)] = texname
        for n in lib.get_vector_parameter_names(material):
            if not any(word in str(n).lower() for word in ("iris", "sclera")):
                continue
            v = (
                material.get_vector_parameter_value(n)
                if dynamic
                else lib.get_material_instance_vector_parameter_value(material, n)
            )
            row["colors"][str(n)] = [v.r, v.g, v.b]
        for n in lib.get_scalar_parameter_names(material):
            if not any(word in str(n).lower() for word in ("pupil", "iris", "sclera")):
                continue
            row["scalars"][str(n)] = (
                material.get_scalar_parameter_value(n)
                if dynamic
                else lib.get_material_instance_scalar_parameter_value(material, n)
            )
        rows[side] = row
    assert len(rows) == 2, "Missing native eye materials for " + id
    save(folder / (id + ".json"), rows)


def read_character(id):
    actor = None
    if id in SAVED:
        asset = u.load_asset(SAVED[id])
        mats = [m.material_interface for m in asset.materials]
    else:
        sub = u.get_editor_subsystem(u.MetaHumanCharacterEditorSubsystem)
        preset = u.load_asset("/MetaHumanCharacter/Optional/Presets/" + id.capitalize())
        assert sub.try_add_object_to_edit(preset)
        actor = sub.spawn_meta_human_actor(preset, True)
        face = next(
            p
            for p in actor.get_components_by_class(u.SkeletalMeshComponent)
            if p.get_name() == "Face"
        )
        asset = face.skeletal_mesh_asset
        mats = face.get_materials()
    try:
        if MODE == "heads":
            lod = 0 if id in SAVED else 3
            location = "mesh-legacy-high" if id in SAVED else "mesh-lod3"
            save(OUT / location / (id + ".json"), engine_mesh(asset, lod, False))
        elif MODE == "eyes":
            read_eyes(id, mats)
        else:
            read_skin(id, mats)
    finally:
        if actor:
            u.get_editor_subsystem(u.EditorActorSubsystem).destroy_actor(actor)
            if hasattr(sub, "remove_object_to_edit"):
                sub.remove_object_to_edit(preset)


if MODE == "cards":
    save(OUT / "groom-raw/styles.json", STYLES)
    for style in sorted({STYLES[id] for id in IDS}):
        read_groom(style)
else:
    for id in IDS:
        read_character(id)
        gc.collect()
        u.SystemLibrary.collect_garbage()

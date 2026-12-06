"""Capture natural and hairless preset plates for both neutral standing roles in Unreal.

Install with prepare_unreal_hair_base.py, unreal_standing_face_landmarks.py
and unreal_standing_portrait.{py,json} in a directory below ClaudeLook/scripts.
To record both native cameras set JIUQUEST_STANDING_CAMERAS=side,front,
JIUQUEST_STANDING_RECIPE to the approved recipe, and CLAUDELOOK_PLAN to a plan
from prepare_standing_camera_plans.py. The hair-off, native dye and optional
authored scalp passes preserve the facial hair on the original natural passes.
"""
import os
import sys
from pathlib import Path

import unreal

here = Path(__file__).resolve().parent
roster = here.parent / 'roster_20261205'
sys.path[:0] = [str(here), str(roster), str(here.parent / 'lib')]

import cl_scenes
import cl_capture
import fc_heads
import preview_donors
from prepare_unreal_hair_base import clear_baked_hair
from unreal_standing_portrait import ensure_standing_portrait
from unreal_standing_face_landmarks import register_landmarks


def bind_portrait_camera():
    make_standing = cl_scenes.standing_still
    sequence = ensure_standing_portrait(recipe_path=os.environ.get('JIUQUEST_STANDING_RECIPE'),
                                        receipt_path=Path(os.environ['CLAUDELOOK_OUT']) / 'standing-pose.json')

    def make_portrait(*args, **kwargs):
        spec = make_standing(*args, **kwargs)
        if spec['camera'] == 'front':
            front = os.environ['CLAUDELOOK_STANDING_SEQUENCE']
            if not unreal.EditorAssetLibrary.does_asset_exist(front):
                raise ValueError(f'Missing front standing sequence {front}')
            spec['sequence'] = front
        else:
            spec['sequence'] = sequence
        return spec

    cl_scenes.standing_still = make_portrait


def set_scalp_with_groom():
    prepare = preview_donors.prepare
    show = fc_heads.show_grooms
    empty = unreal.load_asset('/MetaHumanCharacter/Lookdev_UHM/Skin/Textures/T_BakedGroomDefault')
    if empty is None:
        raise RuntimeError('Missing native empty scalp texture')
    material_textures = {}
    known_faces = {}
    state = cl_capture.Capture.state

    def prepare_pair(owner, donors, report, keep):
        prepare(owner, donors, report, keep)
        for key, source in owner.sources.items():
            materials = source['faceMaterials']
            for material in materials:
                if not isinstance(material, unreal.MaterialInstanceDynamic):
                    continue
                parameters = unreal.MaterialEditingLibrary.get_texture_parameter_names(material)
                if 'HairAttributeMap' in {str(parameter) for parameter in parameters}:
                    material_textures[material.get_path_name()] = material.get_texture_parameter_value('HairAttributeMap')
            record = clear_baked_hair(materials)
            report.setdefault('underHairSkin', {})[key] = record
            for material in materials:
                if material and material.get_path_name() in material_textures:
                    material.set_texture_parameter_value('HairAttributeMap', material_textures[material.get_path_name()])
            known_faces[source['faceMesh'].get_path_name()] = (key, report)
        keep.append(empty)

    def show_pair(parts, hair=True, facial_hair=True):
        visibility = show(parts, hair=hair, facial_hair=facial_hair)
        face = parts['face']
        face_entry = known_faces.get(face.get_skinned_asset().get_path_name())
        if face_entry is None:
            return visibility
        key, report = face_entry
        slots = {}
        for slot in range(face.get_num_materials()):
            material = face.get_material(slot)
            if not material or material.get_path_name() not in material_textures:
                continue
            desired = material_textures[material.get_path_name()] if hair else empty
            material.set_texture_parameter_value('HairAttributeMap', desired)
            actual = material.get_texture_parameter_value('HairAttributeMap')
            if actual != desired:
                raise RuntimeError(f'Incorrect baked scalp map for {key}')
            slots[material.get_name()] = actual.get_path_name() if actual else None
        if not slots:
            raise RuntimeError(f'No bound scalp material on {key}')
        report.setdefault('scalpPasses', []).append({'face': key, 'hair': hair, 'slots': slots})
        return visibility

    preview_donors.prepare = prepare_pair
    fc_heads.show_grooms = show_pair

    def authored_scalp(self, spec):
        if spec["pass"].endswith("__native-scalp"):
            slots = {}
            for role, parts in self.roles.items():
                face = parts["face"]
                own = {}
                for index in range(face.get_num_materials()):
                    material = face.get_material(index)
                    if not material or material.get_path_name() not in material_textures:
                        continue
                    original = material_textures[material.get_path_name()]
                    material.set_texture_parameter_value("HairAttributeMap", original)
                    readback = material.get_texture_parameter_value("HairAttributeMap")
                    if readback != original:
                        raise ValueError("The authored scalp texture was not restored")
                    own[material.get_name()] = readback.get_path_name() if readback else None
                slots[role] = own
            self.R.setdefault("authoredScalp", {})[self.camera_name] = slots
        return state(self, spec)

    cl_capture.Capture.state = authored_scalp


def protect_authored_hair_materials():
    # In-editor preset assemblies can share an already dynamic groom material
    # across the two roles. Restore that original before changing cameras.
    tint = fc_heads.tint_grooms
    apply = cl_capture.Capture.apply_pass
    saved = {}

    def tint_guide(parts, values, keep):
        if "Hair" in values:
            groom = parts["grooms"].get("Hair")
            for index in range(groom.get_num_materials() if groom else 0):
                mat = groom.get_material(index)
                if isinstance(mat, unreal.MaterialInstanceDynamic) and mat.get_path_name() not in saved:
                    requested = values["Hair"]
                    names = fc_heads.material_parameters(mat)
                    scalars = {key: mat.get_scalar_parameter_value(key) for key in requested.get("scalars", {})
                               if key in names["scalars"]}
                    vectors = {key: mat.get_vector_parameter_value(key) for key in requested.get("vectors", {})
                               if key in names["vectors"]}
                    saved[mat.get_path_name()] = mat, scalars, vectors
        return tint(parts, values, keep)

    def apply_registered(self, spec):
        if not spec["pass"].endswith("__hair-guide"):
            for mat, scalars, vectors in saved.values():
                for key, val in scalars.items():
                    mat.set_scalar_parameter_value(key, val)
                for key, val in vectors.items():
                    mat.set_vector_parameter_value(key, val)
            saved.clear()
        return apply(self, spec)

    fc_heads.tint_grooms = tint_guide
    cl_capture.Capture.apply_pass = apply_registered


def set_sampling():
    value=os.environ.get("JIUQUEST_GROOM_SAMPLES")
    if not value:
        return
    samples=int(value)
    if samples not in (24,32,64):
        raise ValueError("Unsupported standing groom sample count")
    previous=cl_capture.normalise
    def normalise(spec):
        return previous({**spec,"spatialSamples":samples,"engineWarmUp":samples,"renderWarmUp":samples})
    cl_capture.normalise=normalise


bind_portrait_camera()
register_landmarks(cl_capture)
set_sampling()
set_scalp_with_groom()
protect_authored_hair_materials()
script = roster / 'standing_previews.py'
exec(compile(script.read_text(encoding='utf-8-sig'), str(script), 'exec'),
     {'__file__': str(script), '__name__': '__main__'})

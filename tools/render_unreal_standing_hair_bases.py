"""Capture natural and hairless preset plates for both neutral standing roles in Unreal.

Install this script, prepare_unreal_hair_base.py and unreal_standing_portrait.{py,json}
together in a directory under ClaudeLook/scripts. Supply the native roster's paired
black/white plan through CLAUDELOOK_PLAN. The four additional clean passes set hair=false
and use {face}__{role}-bald-{color} stems. Both sets keep all authored facial hair.
"""
import os
import sys
from pathlib import Path

import unreal

here = Path(__file__).resolve().parent
roster = here.parent / 'roster_20261205'
sys.path[:0] = [str(here), str(roster), str(here.parent / 'lib')]

import cl_scenes
import fc_heads
import preview_donors
from prepare_unreal_hair_base import clear_baked_hair
from unreal_standing_portrait import ensure_standing_portrait


def bind_portrait_camera():
    make_standing = cl_scenes.standing_still
    sequence = ensure_standing_portrait(receipt_path=Path(os.environ['CLAUDELOOK_OUT']) / 'standing-pose.json')

    def make_portrait(*args, **kwargs):
        spec = make_standing(*args, **kwargs)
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


bind_portrait_camera()
set_scalp_with_groom()
script = roster / 'standing_previews.py'
exec(compile(script.read_text(encoding='utf-8-sig'), str(script), 'exec'),
     {'__file__': str(script), '__name__': '__main__'})

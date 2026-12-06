"""Remove the scalp's baked groom map on a MetaHuman preview before a hair-off render."""

import unreal


def clear_baked_hair(face_materials):
    """Return material readbacks for the native front renderer's underHairSkin report."""
    empty = unreal.load_asset('/MetaHumanCharacter/Lookdev_UHM/Skin/Textures/T_BakedGroomDefault')
    if empty is None:
        raise RuntimeError('The MetaHuman default baked-groom texture is missing')
    before = {}
    after = {}
    for material in face_materials:
        if not isinstance(material, unreal.MaterialInstanceDynamic):
            continue
        parameters = unreal.MaterialEditingLibrary.get_texture_parameter_names(material)
        if 'HairAttributeMap' not in {str(name) for name in parameters}:
            continue
        slot = material.get_name()
        previous = material.get_texture_parameter_value('HairAttributeMap')
        before[slot] = previous.get_path_name() if previous else None
        material.set_texture_parameter_value('HairAttributeMap', empty)
        current = material.get_texture_parameter_value('HairAttributeMap')
        if current != empty:
            raise RuntimeError(f'The baked hair texture is still active on {slot}')
        after[slot] = current.get_path_name()
    if not after:
        raise RuntimeError('No assembled skin material exposed HairAttributeMap')
    return {'hairAttributeBefore': before, 'hairAttributeAfter': after}

"""Capture clean scalps in the roster's frozen side-camera standing pose.

Install next to prepare_unreal_hair_base.py under the native ClaudeLook/scripts directory.
The supplied roster standing shot plan must set hair=false only on the customized fighter.
"""
from pathlib import Path
import sys

here = Path(__file__).resolve().parent
roster = here.parent / 'roster_20261205'
script = roster / 'standing_previews.py'
sys.path[:0] = [str(here), str(roster), str(here.parent / 'lib')]
from prepare_unreal_hair_base import clear_baked_hair
import preview_donors

prepare_with_hair = preview_donors.prepare


def prepare_clean_scalps(owner, donors, report, keep):
    prepare_with_hair(owner, donors, report, keep)
    report['underHairSkin'] = {
        key: clear_baked_hair(source['faceMaterials'])
        for key, source in owner.sources.items()
    }


preview_donors.prepare = prepare_clean_scalps
exec(compile(script.read_text(encoding='utf-8-sig'), str(script), 'exec'),
     {'__file__': str(script), '__name__': '__main__'})

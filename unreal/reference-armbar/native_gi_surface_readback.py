"""Read-only current AthleticNape gi export using its existing owning native API."""
from pathlib import Path
import os
import sys
import traceback
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parent))
from native_common import *
from native_helpers import load_exact


def main():
    out=Path(os.environ['JQ_ARMBAR_GI_READBACK']).resolve()
    check(not out.exists(),'Fresh readback folder required');out.mkdir(parents=True)
    report={'status':'starting','sourceAssetsSaved':False,'projectDescriptorChanged':False}
    before=None
    try:
        check(os.environ.get('JQ_ARMBAR_RUN')=='1','Activation absent')
        check(Path(unreal.Paths.project_dir()).resolve()==ROOT,'Wrong running native project')
        check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(),'Starting content dirty')
        before=snapshot()
        path=PLAN['renderAppearance']['defenderOutfit']
        mesh=load_exact(path,unreal.SkeletalMesh)
        check(hasattr(unreal,'AthleticFitNativeLibrary'),'Owning AthleticFit20261117 plugin not loaded')
        native=out/'current-normal-athletic-gi.json'
        check(unreal.AthleticFitNativeLibrary.export_mesh_description(mesh,str(native)),'Owning current gi export failed')
        data=read(native)
        check(data['sourceMesh']==path and data['status']=='native_mesh_description_exported_readonly','Wrong current mesh export')
        check(data['skinWeightsAvailable'] and len(data['vertices'])>10000,'Current native skin weights unavailable')
        mesh_file=ROOT/'Content'/(path[6:].split('.')[0]+'.uasset')
        report.update(status='current_native_gi_surface_exported_read_only',mesh=path,meshAssetFile=str(mesh_file),
            meshAssetSha256=sha(mesh_file),meshDescription=str(native),meshDescriptionSha256=sha(native),
            nonPositionHash=data['nonPositionHash'],meshHash=data['meshHash'],vertices=len(data['vertices']),
            exporter='AthleticFitNativeLibrary.export_mesh_description',
            pluginLoadedForThisProcessOnly=True)
        check(not unreal.EditorLoadingAndSavingUtils.get_dirty_content_packages(),'Readback dirtied native content')
    except Exception as error:
        report.update(status='failed_read_only_export',error=repr(error),traceback=traceback.format_exc())
        unreal.log_error(traceback.format_exc())
    finally:
        if before is not None:
            after=snapshot();report['changedProtectedFiles']=[p for p,h in before.items() if after.get(p)!=h]
            report['newNativeFiles']=[p for p in after if p not in before]
            if report['changedProtectedFiles'] or report['newNativeFiles']:report['status']='failed_readback_preservation'
        write(out/'report.json',report);unreal.log('ARMBAR_GI_READBACK='+report['status']);unreal.SystemLibrary.quit_editor()


if __name__=='__main__':main()

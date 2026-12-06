"""Read the paired skeletons on every frozen Unreal PIE frame using NullRHI.

Use the same environment and camera/sequence configuration as
render_named_stance_wardrobe.py. This readback runs in memory. The motion
builder verifies each native body, face and garment pose against its Movie
Render Queue frame. `JIUQUEST_STANCE_FACE_BONES=1` also writes all facial
bone transforms for the pose-specific jaw and neckline registration.
"""

import os
from pathlib import Path
import runpy
import sys
import time

import unreal

HERE = Path(__file__).resolve().parent
native = Path(os.environ["JIUQUEST_NATIVE_ROOT"])
sys.path.insert(0, str(native / "athletic-motion-20261118/baseline-lib"))
import cl_capture


def start(self):
    self.view = self.S["cameras"][self.S["camera"]]
    self.editor = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem)
    self.level = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    assert not self.level.is_in_play_in_editor()
    assert unreal.EditorLoadingAndSavingUtils.load_map(self.S["map"])
    self.needs_stage = False
    self.R["renderMethod"] = "Frozen PIE bone readback on NullRHI"
    unreal.EditorPythonScripting.set_keep_python_script_alive(True)
    self.handle = unreal.register_slate_post_tick_callback(self.tick)
    self.pie_requested = time.monotonic()
    self.level.editor_request_begin_play()


def measure(self):
    current_pass = self.S["passes"][0]
    self.apply_pass(current_pass)
    state = self.state(current_pass)
    components = [parts[key] for parts in self.roles.values() for key in cl_capture.PARTS]
    snapshot = cl_capture.digest(cl_capture.snapshot(self.camera, components))
    self.R["captures"].append(
        {
            "camera": self.camera_name,
            "frame": self.frame,
            "nativeSnapshot": snapshot,
            "state": state,
        }
    )
    self.shot_index += 1
    if self.shot_index == len(self.shots):
        self.expected = 0
        self.finish()
    else:
        self.phase = "job"


cl_capture.Capture.start = start
cl_capture.Capture.begin_pass = measure
runpy.run_path(str(HERE / "render_named_stance_wardrobe.py"), run_name="__main__")

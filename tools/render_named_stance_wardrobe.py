"""Capture actual frame-zero clothing, visibility and skeletal registration of a stance.

Run through the same licensed native Movie Render Queue runner as the motion.
Set JIUQUEST_NATIVE_ROOT, JIUQUEST_STANCE_SOURCE_REPORT and, for a neutral
view, JIUQUEST_STANDING_SEQUENCE to its accepted camera-matched sequence.
"""
import json
import os
import sys
from pathlib import Path

import unreal

ROOT = Path(os.environ["JIUQUEST_NATIVE_ROOT"])
sys.path.insert(0, str(ROOT / "athletic-motion-20261118/baseline-lib"))
import cl_capture
sys.path.insert(0, str(Path(__file__).resolve().parent))
from unreal_standing_face_landmarks import register_landmarks

JOB = "standing_wardrobe"
ROLES = ("Attacker","Defender")
PASSES = ("original", "headless", "lead-gi", "other-gi", "lead-belt", "other-belt",
          "lead-isolated", "other-isolated", "lead-head", "other-head", "no-bodies", "room")
register_landmarks(cl_capture)
original_pass = cl_capture.Capture.apply_pass
original_state = cl_capture.Capture.state


def apply_pass(self, row):
    original_pass(self, row)
    name = row["pass"]
    if not hasattr(self, "wardrobe_visibility"):
        self.wardrobe_visibility = {}
    def show(component, visible):
        key = component.get_path_name()
        if key not in self.wardrobe_visibility:
            self.wardrobe_visibility[key] = bool(component.get_editor_property("hidden_in_game"))
        component.set_hidden_in_game(self.wardrobe_visibility[key] or not visible,False)
    for role, parts in self.roles.items():
        short = "lead" if role == "Attacker" else "other"
        head = name in ("original", short+"-head", short+"-isolated")
        body = name in ("original", short+"-isolated", "headless", "lead-gi","other-gi","lead-belt","other-belt")
        outfit = body or name in ("no-bodies", "lead-cloth", "other-cloth")
        # Siblings keep their pose and visibility independent of their attach
        # parents. The native capture validates all three component bone hashes.
        for part, visible in (("face", head), ("body", body), ("outfit", outfit)):
            show(parts[part],visible)
        for groom in parts["actor"].get_components_by_class(unreal.GroomComponent):
            show(groom,head)


def state(self, row):
    value = original_state(self, row)
    components = [("outfit","bones")]
    if os.environ.get("JIUQUEST_STANCE_FACE_BONES") == "1":
        components.append(("face","face-bones"))
    for component, prefix in components:
        path = self.out / (prefix+"-"+self.camera_name+"-"+str(self.frame)+".json")
        if path.exists():
            continue
        skeleton = {}
        for role, parts in self.roles.items():
            skin = parts[component]
            bones = {}
            for index in range(skin.get_num_bones()):
                name = str(skin.get_bone_name(index))
                t = skin.get_socket_transform(name, unreal.RelativeTransformSpace.RTS_WORLD)
                p,q,s = t.translation,t.rotation,t.scale3d
                bones[name] = [p.x,p.y,p.z,q.x,q.y,q.z,q.w,s.x,s.y,s.z]
            skeleton[role] = bones
        path.write_text(json.dumps(skeleton,separators=(",",":")),encoding="utf-8")
    return value


def shot():
    report_path = Path(os.environ["JIUQUEST_STANCE_SOURCE_REPORT"])
    source = json.loads(report_path.read_bytes())
    if source["status"] != "complete":
        # A verified lower-resolution neutral proof supplies the frozen
        # sequence and cameras if only its later high-resolution pass failed.
        probe = json.loads((report_path.parent/"warmup-1280x720-mrq-report.json").read_bytes())
        assert os.environ.get("JIUQUEST_STANDING_CAMERAS")=="side,front"
        assert probe["runtimeVerified"] and probe["status"]=="single_frame_written"
        assert probe["beforeStateSha256"]==probe["afterStateSha256"]
        assert (report_path.parent/"warmup-1280x720.0000.png").is_file()
    s = dict(source["spec"])
    assert s["sets"] == ["dojo_tatami"] and s["camera"] in ("side","front")
    if s.get("view"):
        assert s["view"].split("/")[0].startswith(("standing_stance","stance_","match_greeting"))
    else:
        assert "fcDonors" in s and os.environ.get("JIUQUEST_STANDING_CAMERAS") == "side,front"
        s.pop("view",None)
    frames = [int(i) for i in os.environ.get("JIUQUEST_WARDROBE_FRAMES","0").split(",")]
    assert len(set(frames)) == len(frames) and all(0 <= i < 99 for i in frames)
    if os.environ.get("JIUQUEST_STANDING_SEQUENCE"):
        s["sequence"] = os.environ["JIUQUEST_STANDING_SEQUENCE"]
    # Named cameras crop 2160 of 2560 raw columns to 1620 site pixels.
    # Capturing the full 16:9 camera at 1920 therefore yields one native
    # sample per delivered pixel and avoids supersizing all G-buffers.
    dual = os.environ.get("JIUQUEST_STANDING_CAMERAS") == "side,front"
    width = 2560 if dual else int(os.environ.get("JIUQUEST_WARDROBE_WIDTH","1920"))
    assert width in (1600,1920,2560)
    size = (width,width*9//16)
    # Starting a process straight at the full frame can hang the first
    # strand-shadow pass. These two native preflights let it grow gradually.
    warmups = [[640,360],[1280,720]]
    s.update(job=JOB, frames=frames, width=size[0], height=size[1], spatialSamples=int(os.environ.get("JIUQUEST_WARDROBE_SAMPLES","12")),
             engineWarmUp=24, renderWarmUp=24, warmUpSizes=warmups, stem="{camera}__{pass}" if frames == [0] else "{camera}__{pass}__frame-{frame:04d}",
             timeoutSeconds=1150)
    if os.environ.get("JIUQUEST_STANCE_PER_LIGHT_SHADOWS","1")=="1":
        # A driver can hang in HairStrands::TransmittanceMask(OnePass).
        # Unreal can project the same actual virtual shadow maps per light.
        s["consoleVariables"]={**s.get("consoleVariables",cl_capture.DEFAULT_CONSOLE_VARIABLES),
                               "r.Shadow.Virtual.OnePassProjection":0}
    black=[0.,0.,0.]; white=[1.,1.,1.]
    s["passes"]=[]
    passes = PASSES
    if os.environ.get("JIUQUEST_STANDING_CAMERAS") == "side,front":
        # Paired skin-free white and black references recover genuine jacket
        # cloth where a donor neck penetrates the collar.
        passes += ("lead-cloth", "other-cloth")
    for name in passes:
        gi = {r: (white if name in (prefix+"-gi", prefix+"-cloth") else black) for r,prefix in zip(ROLES,("lead","other"))}
        belt = {r: (white if name == prefix+"-belt" else black) for r,prefix in zip(ROLES,("lead","other"))}
        s["passes"].append({"pass":name,"gi":gi,"belt":belt})
    return s


cl_capture.Capture.apply_pass = apply_pass
cl_capture.Capture.state = state
cl_capture.run(JOB, shot)

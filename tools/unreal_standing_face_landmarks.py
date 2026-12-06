"""Record the registered MetaHuman face and neck joints of each captured standing role."""
import math
import os


FACIAL_JOINTS = (
    "FACIAL_L_Eye", "FACIAL_R_Eye", "FACIAL_L_Pupil", "FACIAL_R_Pupil",
    "FACIAL_L_EyeParallel", "FACIAL_R_EyeParallel", "FACIAL_L_Ear", "FACIAL_R_Ear",
    "FACIAL_C_NoseBridge", "FACIAL_C_NoseTip", "FACIAL_C_Forehead", "FACIAL_C_Chin",
    "FACIAL_C_Chin1", "FACIAL_C_Chin2", "FACIAL_C_Chin3", "FACIAL_C_Jaw", "FACIAL_C_Jawline",
    "FACIAL_L_Jawline", "FACIAL_R_Jawline", "FACIAL_L_Jawline1", "FACIAL_R_Jawline1",
    "FACIAL_L_UnderChin", "FACIAL_R_UnderChin", "FACIAL_C_UnderChin",
    "FACIAL_L_ForeheadOut", "FACIAL_R_ForeheadOut",
    "FACIAL_L_CheekOuter", "FACIAL_R_CheekOuter", "FACIAL_C_LipUpper", "FACIAL_C_LipLower",
    "head", "neck_01", "neck_02",
)
HAND_JOINTS = tuple(f"{digit}_{joint}_{side}" for side in ("l", "r")
                    for digit in ("index", "middle", "ring", "pinky", "thumb") for joint in ("01", "02", "03"))


def joint_locations(component, joints, head=None):
    result = {}
    origin = component.get_world_transform().translation
    socket_exists = getattr(component, "does_socket_exist", None)
    for name in joints:
        if component.get_bone_index(name) < 0 or (socket_exists and not socket_exists(name)):
            continue
        location = component.get_socket_location(name)
        # A compiled MetaHuman can retain an inactive facial-joint name in the
        # skeleton. Unreal returns the component origin for those sockets.
        xyz = (location.x, location.y, location.z)
        if math.dist(xyz, (origin.x, origin.y, origin.z)) < .001:
            continue
        if head is not None and math.dist(xyz, (head.x, head.y, head.z)) > 30:
            continue
        if all(math.isfinite(v) for v in xyz):
            result[name] = [round(v, 6) for v in xyz]
    return result


def register_landmarks(capture_api):
    original_state = capture_api.Capture.state
    original_normalise = capture_api.normalise

    def normalise(spec):
        views = os.environ.get("JIUQUEST_STANDING_CAMERAS")
        if views:
            selected = views.split(",")
            if set(selected) != {"side", "front"} or len(selected) != 2:
                raise ValueError("Expected side,front for a two-camera standing capture")
            spec = {**spec, "views": selected, "stem": "{camera}__{pass}"}
        if os.environ.get("JIUQUEST_STANDING_NATIVE_ONLY") == "1":
            # The full-resolution MRQ still keeps its engine/render warm-up.
            # Omit separate scratch shots that reallocate the GPU at other sizes.
            spec = {**spec, "warmUpSizes": []}
        return original_normalise(spec)

    def state_with_landmarks(self, pass_spec):
        state = original_state(self, pass_spec)
        # Preserve the selected camera with its native groom/skin readback in
        # a job that renders the same head plan from two different cameras.
        if getattr(self, "head_row", None) and self.head_row["pass"] == pass_spec["pass"]:
            self.head_row.setdefault("camera", self.camera_name)
        for role, parts in self.roles.items():
            face = parts["face"]
            state["roles"][role]["faceLandmarksWorldCm"] = joint_locations(face, FACIAL_JOINTS, face.get_socket_location("head"))
            state["roles"][role]["handLandmarksWorldCm"] = joint_locations(parts["body"], HAND_JOINTS)
        return state

    capture_api.Capture.state = state_with_landmarks
    capture_api.normalise = normalise

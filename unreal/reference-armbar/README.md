Reference armbar: native authoring and capture
============================================

This is a draft production workflow, not technique acceptance. The source video
stays local. Only the root operator launches dedicated hidden Unreal processes,
waits for their reports and owns cleanup. Preserve the user's existing open
editor sessions. No helper launches an engine automatically or deploys the app.

Native host and appearance
-------------------------

Host: C:/Users/erikc/JQRuntime/PackBTechniqueAuthor_20261111/JQCharacterControl.uproject

Use the current published Standard MetaHuman body, original Standard face and
SideSweptFringe hair. The current f7d plan uses the normal MotionNapeV1 standing
athletic gi for BOTH grounded roles, with white/navy material colors. Its exact
outfit path for both roles is
`/Game/AthleticFit_20261117/MotionNapeV1/SK_standing_gi_AthleticNapeV1.SK_standing_gi_AthleticNapeV1`.
The original v1 plan used a standing-tail variant on white; that historical
appearance is not the current f7d configuration. Read `renderAppearance` in the
generated correction plan rather than assuming the original target-config defaults.
AthleticMotionTransfer_20261118 is a transfer folder, not a project. ClaudeLook
need not be changed for this fixed appearance. Native character assets remain
editable; the chosen fixed-look MP4 delivery does not provide runtime appearance
customization.

Source preparation and first native inspection
---------------------------------------------

1. Run prepare_source.py --source <draft.glb> --output <fresh-evidence-folder>
   --version v1. Optional --native-project selects another existing host. The
   reducer retains two body rigs/parent tracks and checks every decoded motion
   channel for exact equality. It writes a reduced GLB and plan.json.
2. Launch native_import.py, then native_retarget.py, then native_scene.py in
   separate fresh processes with JQ_ARMBAR_PLAN=<absolute plan.json> and
   JQ_ARMBAR_RUN=1. Each saves only new assets in its armbar namespace and writes
   a stage report. Read report status; exit code alone is insufficient.
3. The first scene preserves paired parent tracks and matches each Body clip on
   one sequence clock. Its native-v1 pilot exposed a real retarget defect and
   remains preserved as failed visual evidence. Do not release that first pass.

Correction provenance and current f7d draft
-------------------------------------------

Read-only native_pose_diagnostic.py compared imported source, retargeted clip and
actual captured joints. Interchange's skeletal bind-pose root included initial
actor placement, while its animated root had zero translation. Generic retarget
scaling introduced about 20 cm of root offset and displaced the pelvis. Scene
parent motion itself matched the source and was retained.

Run these using the ORIGINAL native-v1 plan and JQ_ARMBAR_RUN=1:

- native_retarget_fix.py with JQ_ARMBAR_FIX_VERSION=f2 reuses the valid import and
  writes new RetargetFix/f2 assets. It copies source pelvis/contact goals and
  removes the measured constant animation-root artifact. Source hand/foot
  locations improved substantially, but the native pole-alignment operation
  reversed elbow bend planes. Preserve f2 as an intermediate, not a release.
- native_arm_plane_fix.py with JQ_ARMBAR_FIX_VERSION=f3 duplicates only the f2
  clips. Per original key, it twists each upperarm subtree around the
  shoulder-to-wrist axis to match the projected source elbow plane, then
  counter-rotates the hand. Dense native readback found wrist displacement under
  0.000043 cm and unchanged root/pelvis, bone translations and scales. Maximum
  adjacent elbow step was 4.44 cm for attacker and 0.54 cm for defender.
- native_scene_fix.py with version f3 writes new SceneFix/f3 map/sequence assets,
  replacing Body clips while preserving parent tracks.

The native athlete's arms are longer than the source rig's. Equal wrist contacts
and preserved native bone lengths do not imply identical elbow coordinates.
At frame 210, differing shoulder positions change the shoulder-to-wrist axes;
raw elbow-plane angles differ 23–27 degrees even though the projected plane match
is exact. Inspect torso/shoulder posture and visible contacts before deciding
whether further correction is needed. Numerical preservation is not appearance
or technique approval.

The f5 animation was authored from the f3 paired clips. It is not the
automatic export from the separate official Markerless trial. The original
paired source was a video-guided skeletal draft; f4/f5 deliberately change its
upper-body motion to fit the native athlete and improve visible contact.

- `native_contact_fix.py` produced f4 from f3 using exported native body-skin
  geometry. It placed opening chest/lapel targets, authored a two-hand cuff
  grip, and added up to 25 degrees of late spine flexion. Its first inspection
  still showed a bent captured arm. Preserve those intermediate clips/reports.
- `native_contact_fix_f5.py` also starts from f3, using the shared contact
  authoring code with revised physical opening sides and a smooth captured-arm
  extension toward 99% of the actual native arm-chain length above the hip.
  It retains the paired parent/root/hip/leg motion and native bone lengths.
  It writes new `/RetargetFix/f5/Attacker_Armbar` and `Defender_Armbar` assets.
- `native_scene_fix.py` with version f5 supplies the current paired map/sequence
  and `retarget-fix-f5/plan.json`. The f5 plan also selects the normal gi for
  both roles and an elevated reverse front inspection camera.

The authoring report is
`C:/Users/erikc/Documents/Codex/2026-11-29/JiuQuestArmbarEvidence/native-v1/retarget-fix-f5/report.json`.
It records `baseCorrection: f3`, source helper hashes, body-skin source/hash,
`sourceMotionChangedByNativeAuthoring: true`, and
`parentRootHipLegMotionUnchanged: true`. Native FK readback has negligible
numerical residual; that does not establish garment contact or faithful motion.
The 3.6 cm cuff cylinder is an authoring model, not measured rendered cloth.
Occluded finger placement is an authored plausible grip, not exact recovered
finger motion. `contactValidated` and `renderValidated` remain false; the plan's
`contactAccepted` and `renderAccepted` also remain false.

Later native visual review found that f5's transition wrist passed through the
white gi. The following fresh versions preserve that failed evidence:

- `native_grip_timing_fix.py` produced f6 from f5. It keeps the first wrist
  control through the turn and blends the second hand onto the cuff. It retains
  the original paired roots, legs and finish; its intermediate cuff was still
  inside the gi, so grip-target residual alone did not validate contact.
- `native_gi_surface_readback.py` exports the actual current normal athletic gi
  read-only using the existing AthleticFit20261117 plugin. The validated receipt
  is `native-v1/current-gi-readback-v1/report.json`. It checks the native asset
  hash and the unchanged topology/weight mapping before the CPU skinning guide
  uses current garment positions. No project descriptor or plugin binary was
  changed. The initial whitelist failure and case-sensitive bone-lookup failure
  remain preserved as f7 and f7b evidence. The consumer resolves Unreal FName
  bone names case-insensitively (for example `thigh_twistcor` versus
  `thigh_twistCor`) with a unique mapping; it does not invent missing transforms
  or replace current garment positions with a donor mesh.
- `native_pass_clearance_fix.py` produced f7c from f6. It widens the head-side
  passing leg to match the visible extended-leg sweep and moves the shared
  wrist/forearm outside the posed gi during the turn. Bone lengths, actor roots,
  pelvis motion and opposite leg are preserved; the passing foot returns to
  its exact original landing by frame175 and the pair's finish by frame195.
  Frozen native images improved, but independently selected elbow planes caused
  a 39.65 cm adjacent elbow jump. This is a failed motion version.
- `native_pass_continuity_fix.py` produces the current f7d from f6 with the same
  spatial targets, transporting the previous elbow plane between frames. Its
  maximum adjacent captured-elbow step is 2.89 cm. It also gives the free left
  palm visible support on the receiver's upper collar beside the base of the
  head through the leg pass, then joins the wrist by frame175. Reference6.7s
  and7.15s support this contact region, but partly obscure the exact palm surface;
  this is not an assertion of reconstructed forehead contact.

For f7d, use the original native-v1 plan, `JQ_ARMBAR_FIX_VERSION=f7d`, and
`JQ_ARMBAR_GI_READBACK=current-gi-readback-v1`, then run `native_scene_fix.py`
for the same version in a separate process. The report records preserved
opening/finish readback within 0.00003 cm and no protected native asset changes.
This final draft is the authored source and native correction chain described
above, not output from the separate official Markerless trial. The original
paired source, native inputs, reports and failed versions remain preserved.
The 38.11-degree right-foot rotation at frame118 is identical in the f6 input
and f7d output; this establishes provenance, not acceptable visible motion.
Surface ellipses and head bounds are conservative authoring guides, not rendered
cloth collision. Actual f7d images were checked at the forearm clearance fade
at frame190 and the passing foot near the head around frame168. Sampled pose
review found no visible penetration at those inspected moments; it does not
establish every-frame collision clearance. Correction assets retain their
original draft acceptance flags, with later checks recorded separately.

The f7d authoring and capture helpers are frozen. Both final performer renders
completed 540 PNGs each (270 frames per camera), with same-frame native clock
readback throughout. Sampled frozen-pose timing passed for 17 fighter images and
8 opponent images; opponent parent/body bindings and material colors verify the
role swap. Four MP4s were encoded and imported locally, preserving the prior
18 catalog rows and 36 files. The read-only native handoff receipt is complete
at `JiuQuestArmbarEvidence/native-handoff-f7d-v1/receipt.json`; it saved, copied
and exported no native assets. Local validation passed all 445 unit tests,
the verified release build, the existing technique-player browser regression,
and the actual mounted-armbar media suite on desktop and 390/320px phone
viewports, including both Arena roles. Production delivery is checked separately
through the release workflow and the deployed release.json identity.
These checks are not qualified choreography
approval or proof of exact video reconstruction. Delivery remains fixed-look
Unreal video; editable native source does not make hair/gi customization update
inside those MP4 files.

Native capture
--------------

prepare_capture.py --plan <f5 plan.json> --output <fresh-capture-folder>
--performer fighter --frames 0,85,122,150,210,269 --views side,front
--width 1280 --height 720 --samples 8 --shadow-profile native
--cameras-json <camera-overrides.json>

Launch native_capture.py with JQ_ARMBAR_RUN=1 and
JQ_ARMBAR_CAPTURE_REQUEST=<capture-request.json>, using full graphics, not
NullRHI. It waits for asset/shader compilation, enters PIE, proves clock advancement
and actor/Body bindings, evaluates the requested frame until skeletal stability,
and writes actual MRQ PNGs. The successful first six-image pipeline pilot took
about 56 seconds; its character motion was subsequently rejected and corrected.
Opposite-role requests swap both parent and skeletal motion bindings together.

`--shadow-profile native` writes `shadowProfile: "native"` into the fresh request.
It changes only VSM local-light ray count to 7, samples per ray to 8, and adaptive
ray count to 1, matching the installed engine defaults. Requests omitting the
profile retain the legacy 16/16/adaptive-off overrides. Other values are rejected.
Hair and shadows remain enabled; the setting applies only to this capture job.
The effective settings are recorded in `renderOptions` and the job spec.
Continuous rendering also verifies native console readback before each view.

The first f5 1280x720 attempt timed out in the VirtualShadowMapProjection compute
shader during warm-up. Its failure and GPU dump are preserved. The following
640x360 inspection succeeded. The native-profile 1280x720 inspection then
completed all 12 requested images in `inspect-fighter-native-shadows-v3`; this
proves capture completion, not final technique acceptance. The pinned
`capture_runtime.py` remains unchanged. Prior helper copies and validation are
under `native-v1/capture-helpers-before-native-shadows`.

Both preparers accept `--cameras-json`, containing a nonempty object whose keys
are `side` and/or `front`. Each view must have exactly `position` and `aim`, each
with three finite numeric coordinates; identical position and aim are rejected.
Boolean coordinates, unknown views/fields, and non-finite numbers are rejected.
Overrides merge only the named views and affect the transient job cameras, with
no scene asset saves. The current three-quarter side override is:

```json
{"side":{"position":[290,-250,245],"aim":[30,-35,45]}}
```

The f5 plan's retained front camera is `[120,-250,320]` aimed at `[30,-35,35]`.
Later correction plans contain a reverse inspection camera; explicitly override
the front view with the intended delivery camera in fresh capture requests.
The f7d wide front is `[-330,-130,280]` aimed at `[15,-35,40]`. Its frozen
122/150/190/269 inspection shows wrist control, support post and every foot;
this view was selected for the completed final continuous renders. The older elevated
front remains preserved for comparison. These pose checks do not accept the
complete animation; see `retarget-fix-f7d/independent-pose-review-v1.json`.
The completed inspection records these actual camera transforms. Keep camera
positions, aims, FOV and shadow profile consistent between the frozen references
and continuous comparison. Generate fresh requests after changing any helper;
their hashes intentionally reject older requests.

The conservative full-video option is `prepare_capture.py --mode video`; it
evaluates all original 30 fps frames separately. `prepare_video.py` and
`native_video.py` provide continuous MRQ capture with one warm-up per view:

prepare_video.py --plan <f5 plan.json> --output <fresh-continuous-folder>
--performer fighter --views side,front --width 1280 --height 720 --samples 8
--shadow-profile native --cameras-json <same-camera-overrides.json>
--evaluation-mode sync-output-frame

Launch `native_video.py` with the same activation/request environment variables.
Its duplicate sequence lives in the explicit `/Engine/Transient` package and
is never saved. Native movie-pipeline duplication with a null outer crashed an
earlier pilot; that failure is preserved. Pilot3 rendered a genuine neutral
pose in frame 0 because MRQ warm-up evaluated before the animation section.
Pilot5 enabled nearest valid skeletal-section evaluation only on the transient
sequence, without changing section timing or key offsets. It completed 30
distinct PNGs. Its first PNG was visually compared with the frozen v1 frame 0,
and observed first-pose joints matched to floating-point precision. This passes
the first-pose regression only; it does not accept v1 contacts or prove every
later output frame's timing. Evidence is in
`native-v1/capture-pipeline-pilot5/first-pose-review.json`.

The full f5 `continuous-fighter-native-shadows-v1` run completed 540 PNGs but
FAILED the later-frame timing comparison. In both views, frozen frames
85/122/150/210 matched continuous 86/123/151/211 better than their nominal
frames across several image blur scales. Frame 0 matched through the nearest
section clamp; the almost stationary finish could not resolve a one-frame
difference. Preserve this run as timing-failed evidence, not final delivery.
`pixel-alignment-diagnostic.json` and the labelled comparison sheets record
the result. A successful first-pose test alone did not detect this error.

Use explicit `prepare_video.py --evaluation-mode sync-output-frame` for the
corrected path. It synchronously calls `SetPlaybackPosition` at the SAME MRQ
output frame before rendering, with native before/after clock readback and
joint samples. It does not shift section keys, output labels, parent motion,
or source animation. The recorded sequence evaluation type is FRAME_LOCKED;
the flush corrects the observed render lag without changing that source mode.

The frame 85 pilot passed image and joint comparison. A short run beginning at
120 hit another GPU timeout before completed outputs and remains preserved.
The full `continuous-clock-full-v4` run starting at 0 then completed 540 PNGs
(both views 0..269) in about 49 seconds with the synchronous mode. All 540 native
clock readbacks match their requested output frames. Independent frozen-pose
checks at 0/85/122/150/210/269 in both views match world joints within
8.1e-14 cm. Every moving checked frame 85/122/150/210 is now the best
same-frame image match against adjacent outputs at blur radii 0/1/2/4, and both
comparison sheets were visually reviewed. The near-static finish's adjacent
pixels cannot independently resolve one frame; its native clock/joints match.

This is sampled timing verification, not an independent comparison of every
rendered frame or acceptance of f5's known contact defects. Evidence and the
frozen helper hashes are `continuous-clock-full-v4/timing-review-v1.json` and
`verified-helper-hashes.json`. Keep those helpers unchanged for subsequent
requests unless a new failure justifies another bounded correction. New native
animation versions still require their own pose/contact review.

The exact helper baseline accepted for these sampled timing checks is:

| File | SHA-256 |
| --- | --- |
| native_capture.py | c3d7380bb95663939e694f2622952bc6d3c51fbb3e63e7888d6260e80d86a75f |
| native_video.py | fb6f2d7e762ab9cfdb720d0209d01b2ce1f6cf928ac5a07c11f07a15c2f96394 |
| prepare_capture.py | 041c1dec3a8745db3011fef5f4f53a10b0fcfa8c1ae12354a523199836d28b66 |
| prepare_video.py | 3d7808e9bf8c2833062a87190adb06c727831d2202c288b7ae5af334b7936cba |
| capture_runtime.py | fc2b65e91a3d9a967e00760772bb66e8f4f6a50fac6d1beea96bb1d5efada3a3 |

Verification includes syntax checks; rejecting eight malformed profile/camera
options; omitted-option/default preservation; source/helper/image hash checks;
complete ordered output frames 0..269 in both views; 540 same-frame synchronous
clock readbacks; and the frozen-pose/pixel comparisons described above. Keep
`native` shadows, `sync-output-frame`, matching reference cameras and a start
frame of 0 for full renders. Prepare each performer separately against the
completed scene report for the new animation version. This baseline does not
accept an animation, garment contact, appearance customization, or deployment.

Final f7d sampled timing and role checks passed. Evidence is in
`continuous-fighter-final-cameras-v2/timing-and-foot-turn-review-v1.json` and
`continuous-opponent-final-cameras-v1/timing-and-role-review-v1.json` beneath
`native-v1/retarget-fix-f7d`. Fighter checks cover 12 side and 5 wide-front frozen
images; opponent checks cover 4 frames in both views. Maximum sampled joint
residuals are below 0.000000000001 cm. Native role-space poses also agree between
performers across every observed output frame. The 116..121 foot-turn images
show a rapid sole roll without an isolated skeletal teleport; its inherited
authored rotation does not establish exact source-video motion. Source PNGs
were not edited, and nearly stationary finish pixels alone cannot resolve a
one-frame difference. These are sampled image checks, not independent visual
comparison of every frame or qualified technique approval.

For future captures, compare frozen poses to their same continuous frames and
inspect adjacent frames where a one-frame offset could be concealed.
The CPU helper `JiuQuestArmbarEvidence/analysis-tools/review_frame_alignment.py`
creates labelled n-1/n/n+1 comparisons and frozen-joint projection overlays;
it never changes source PNGs or sets acceptance. `pipelineFrame` is an MRQ output
label, while `sequenceSeconds` records the actual time seen by the Slate
observer. Pilot observations could see the preceding evaluation; do not treat
output labels alone as exact pose-time proof or claim all frames are aligned.

Keep every failed attempt and use fresh output folders. Encode only successful,
ordered native outputs at original fps; no retiming or image edits conceal
contact defects. Compare chest posts, grips, turn, leg-over-head, finish, release,
mat contact, wrist orientation, elbows and cloth with the reference before release.

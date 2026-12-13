# JiuQuest armbar study

This project uses the same 321-frame animation for Unreal Engine 5.9 and Three.js. The source take runs at 24 fps for 13.375 seconds.

## Published viewer

Training opens [the Unreal armbar](https://jiuquest.com/armbar/) in a separate tab. The player has fixed athletes. The regular film, Three.js opening pose and Arena keep their existing controls and cast. The browser loads the large player only when a visitor opens the viewer. The viewer offers the existing film if WebGPU is unavailable.

After rebuilding locally, run `node Tools/stage_pages.mjs` from this directory to refresh the browser files in `public/armbar` and the SHA-256 inventory in `pages.json`. Pass the path to a different Shipping Wasm directory as the first argument if needed. Keep the source motion, GLB, debugging and editor files private. Stage only the browser distribution. The worker is scoped to the viewer and enables cross-origin isolation on its first reload. It decompresses the module from one gzip part before the loader's integrity check. This keeps the module small enough for Git and works on Pages without custom response headers.

Run `pnpm test` and `pnpm release:build` at the repository root. With `pnpm preview --port 8963` serving the build, run these checks in this directory with WebGPU-capable Edge. For a release check, substitute the published URL, including the trailing slash.

~~~powershell
node Tools/test_unreal.mjs http://127.0.0.1:8963/armbar/
node Tools/test_pages.mjs http://127.0.0.1:8963/armbar/
~~~

## Open the previews

After packaging, run the following from this folder with PowerShell 7. It reuses matching servers already running.

~~~powershell
.\Tools\start_previews.ps1
~~~

- [Unreal Engine 5.9](http://127.0.0.1:8959/index.html) uses WebGPU and WebAssembly. Drag to orbit and scroll to zoom. Press Space to pause, R to replay, S to cycle speeds, F to reset the camera, and the left or right arrow to step through frames.
- [Three.js](http://127.0.0.1:8760/?compare=1) uses WebGL 2. The comparison view matches the default Unreal camera and uses a full-window drawing buffer. The [regular viewer](http://127.0.0.1:8760/) adds camera presets and automatic orbit.
- Both servers bind to 127.0.0.1. Closing a browser tab leaves the servers available for another test.

## Reproduce the test

Use the repository's Node dependencies, including Playwright, and the installed Microsoft Edge browser. With both servers running, close other 3D views, then run the following from this folder.

~~~powershell
node Tools/compare.mjs
node Tools/report.mjs
~~~

Open [the comparison](http://127.0.0.1:8760/compare) or the generated **Local/Armbar comparison.html**. It contains paired screenshots from the actual tests. The report works offline. Its links to the interactive scenes require the local servers. Use the commands above for a single run, or run `node Tools/compare.mjs --repeat` followed by `node Tools/report.mjs --three-runs` for medians across three trials with the order reversed on the second trial.

The test runs each renderer separately in a fresh headless Edge context. It counts compositor events from Edge's Display::FrameDisplayed trace over the same 12-second window, starting one second after the first draw. It also records Unreal HUD draws and Three.js render calls during one playback before capturing stills. Compositor and renderer rates can differ. The source animation has 24 samples per second. The first draw and received byte counts describe the local server settings and include startup code. They do not predict an internet download time.

Three.js skins the meshes on the GPU and uses the GLB textures. The Unreal prototype applies bone transforms to the vertices on the CPU, updates a procedural mesh once per animation sample, and uses colors sampled at vertices. This compares two working approaches. Differences in lighting, shading, animation interpolation, skinning, and compression affect the results.

## Rebuild locally

The generated GLB, raw motion, Unreal build directories and screenshots stay out of Git. Keep the Maya source private. If the generated files are already present, a rebuild only needs the last command.

~~~powershell
& "$env:ProgramFiles\Autodesk\Maya2027\bin\mayapy.exe" -B Tools/export_armbar.py $CorrectedScene --athletes $StandingModel
& $Python -B Tools/check_armbar.py
& $Python -B Tools/pack_armbar.py
.\Tools\build_web.ps1
~~~

Set $CorrectedScene to the corrected recipient-head Maya scene and $StandingModel to the JiuQuest standing_stance.glb. The exporter verifies both file hashes. Set $Python to a Python executable with NumPy and Pillow.

The local build uses the 5.9 installation with Epic's platform_Wasm module, Visual Studio C++ tools and Emscripten 6.0.10. The paths in the scripts are overridable. Launch the scripts in PowerShell 7. The build produces a Shipping archive under JQRuntime\ArmbarWeb59\Archive in the user profile. Serve only the Wasm folder with Epic's server, which supplies cross-origin isolation and byte-range support. The separate Wasm-Debug folder is private.

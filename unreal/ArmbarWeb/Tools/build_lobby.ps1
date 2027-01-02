# Build the lobby independently of the technique player's private cook directory.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $EngineRoot,
    [Parameter(Mandatory)][string] $EmsdkRoot,
    [Parameter(Mandatory)][string] $BuildDirectory
)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$engine = (Resolve-Path (Join-Path $EngineRoot 'Engine')).Path
$sdk = (Resolve-Path $EmsdkRoot).Path
$root = [IO.Path]::GetFullPath($BuildDirectory)
if (Test-Path -LiteralPath $root) { throw 'Choose a new local directory outside the repository for this cook.' }
$repo = (Resolve-Path (Join-Path $source '../..')).Path
if ($root.StartsWith($repo + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Keep the build and debug files outside the repository.'
}
$project = Join-Path $root 'ArmbarWeb'
$archive = Join-Path $root 'Archive'
$game = Join-Path $project 'ArmbarWeb.uproject'
New-Item -ItemType Directory -Path "$project\Content\Playback" -Force | Out-Null
Copy-Item -LiteralPath "$source\ArmbarWeb.uproject","$source\Source","$source\Config" -Destination $project -Recurse
& "$sdk\emsdk_env.ps1" *> $null
$env:WASM_EMSDK_ROOT = $sdk
$env:EMSDK = $sdk
$env:Path = "$(Split-Path -Parent $env:EMSDK_PYTHON);$env:Path"
& "$engine\Build\BatchFiles\Build.bat" ArmbarWebEditor Win64 Development "-Project=$game" -NoHotReloadFromIDE -WaitMutex -MaxParallelActions=4
if ($LASTEXITCODE -ne 0) { throw 'Unreal Editor build failed.' }
& "$engine\Build\BatchFiles\RunUAT.bat" -WaitForUATMutex BuildCookRun "-project=$game" -platform=Wasm -clientconfig=Shipping -build -cook -stage -pak -iostore -package -archive "-archivedirectory=$archive" -unattended -noP4 -nocompileeditor -WasmNoBrotli '-UbtArgs=-MaxParallelActions=4'
if ($LASTEXITCODE -ne 0) { throw 'Unreal lobby packaging failed.' }
& node "$PSScriptRoot\stage_lobby.mjs" "$archive\Wasm"
if ($LASTEXITCODE -ne 0) { throw 'Lobby staging failed.' }

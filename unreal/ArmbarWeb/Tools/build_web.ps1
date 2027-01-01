# Local shipping build. Uses the SDK only in this PowerShell process.
[CmdletBinding()]
param(
    [string]$EngineRoot = "$env:USERPROFILE\Epic Games\UE_5.9",
    [string]$SdkRoot = "$env:USERPROFILE\JQRuntime\SDK59\emsdk",
    [string]$Output = "$env:USERPROFILE\JQRuntime\ArmbarWeb59\Archive",
    [switch]$VerifyOnly,
    [switch]$CompileOnly,
    [switch]$UseCompiledGame,
    [switch]$SkipEditorBuild
)
$ErrorActionPreference = 'Stop'
$projectFolder = Split-Path -Parent $PSScriptRoot
$project = Join-Path $projectFolder 'ArmbarWeb.uproject'
$engine = Join-Path $EngineRoot 'Engine'
$batch = Join-Path $engine 'Build\BatchFiles'
$uat = Join-Path $batch 'RunUAT.bat'
$version = Get-Content -LiteralPath "$engine\Build\Build.version" -Raw | ConvertFrom-Json
if ($version.MajorVersion -ne 5 -or $version.MinorVersion -ne 9) { throw 'Select an Unreal Engine 5.9 installation.' }
if (!(Test-Path -LiteralPath "$projectFolder\Content\Playback\armbar.bin")) { throw 'Run pack_armbar.py first.' }
if (!(Test-Path -LiteralPath "$engine\Platforms\Wasm\Build\Tools\web\serve.py")) { throw 'The Unreal WebAssembly platform files are missing.' }
if ((Get-Content -LiteralPath "$SdkRoot\upstream\emscripten\emscripten-version.txt" -Raw).Trim().Trim('"') -ne '6.0.10') {
    throw 'This Unreal release expects Emscripten 6.0.10.'
}
& "$SdkRoot\emsdk_env.ps1" *> $null
if ($LASTEXITCODE -ne 0) { throw 'Emscripten activation failed.' }
$env:WASM_EMSDK_ROOT = $SdkRoot
$env:EMSDK = $SdkRoot
$env:Path = "$(Split-Path -Parent $env:EMSDK_PYTHON);$env:Path"
function Invoke-ArmbarBuildStep([string]$FilePath, [string[]]$Arguments) {
    Write-Host "[$(Get-Date -Format T)] $($Arguments[0])"
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Unreal build step $($Arguments[0]) exited with code $LASTEXITCODE." }
}
Invoke-ArmbarBuildStep $uat @('Turnkey', '-command=VerifySdk', '-platform=Wasm', '-unattended')
if ($VerifyOnly) { return }
$storage = Join-Path (Split-Path -Parent (Split-Path -Parent $projectFolder)) 'tools\prepare_output_storage.ps1'
if (Test-Path -LiteralPath $storage -PathType Leaf) {
    & $storage -Mode Armbar
    if (!$CompileOnly) {
        # A caller may supply a shared parent. Only the generated Wasm subtree belongs to us.
        $archive = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
        & $storage -Mode Output -Directory (Join-Path $archive 'Wasm')
    }
}
if (!$SkipEditorBuild) {
    Invoke-ArmbarBuildStep "$batch\Build.bat" @('ArmbarWebEditor', 'Win64', 'Development',
        "-Project=$project", '-NoHotReloadFromIDE', '-WaitMutex', '-MaxParallelActions=4')
}
if ($CompileOnly) {
    Invoke-ArmbarBuildStep "$batch\Build.bat" @('ArmbarWeb', 'Wasm', 'Shipping',
        "-Project=$project", '-WaitMutex', '-MaxParallelActions=4')
    return
}
Invoke-ArmbarBuildStep $uat @('BuildCookRun', "-project=$project", '-platform=Wasm',
    '-clientconfig=Shipping', $(if ($UseCompiledGame) { '-skipbuild' } else { '-build' }), '-cook', '-stage', '-pak', '-iostore', '-package',
    '-archive', "-archivedirectory=$Output", '-unattended', '-noP4', '-nocompileeditor',
    '-WasmNoBrotli', '-UbtArgs=-MaxParallelActions=4')
if (!(Test-Path -LiteralPath "$Output\Wasm\index.html")) { throw 'No shipping web page was produced.' }
Write-Host "Armbar Web ready at $Output\Wasm"

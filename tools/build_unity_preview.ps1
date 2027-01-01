param(
    [string]$UnityEditor,
    [switch]$TestOnly,
    [string]$OutputPath
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$projectPath = Join-Path $repoRoot 'unity\JiuQuestCombat'
$evidencePath = Join-Path $repoRoot 'tmp\unity'
New-Item -ItemType Directory -Path $evidencePath -Force | Out-Null

if (-not $UnityEditor) {
    $candidates = @(
        'C:\Unity\6000.3.28f1\Editor\Unity.exe',
        (Join-Path $env:LOCALAPPDATA 'Unity\Editors\6000.3.28f1\6000.3.28f1\Editor\Unity.exe'),
        (Join-Path $env:LOCALAPPDATA 'Unity\Editors\6000.3.28f1\Editor\Unity.exe'),
        'C:\Program Files\Unity\Hub\Editor\6000.3.28f1\Editor\Unity.exe'
    )
    $UnityEditor = $candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (-not $UnityEditor -or -not (Test-Path -LiteralPath $UnityEditor -PathType Leaf)) {
    throw 'Unity 6000.3.28f1 was not found. Supply -UnityEditor with its full executable path.'
}
$version = (Get-Item -LiteralPath $UnityEditor).VersionInfo.ProductVersion
if ($version -notlike '6000.3.28f1*') {
    throw "This preview is pinned to Unity 6000.3.28f1; selected editor reports $version."
}

& (Join-Path $PSScriptRoot 'prepare_output_storage.ps1') -Mode Unity
$logPath = Join-Path $evidencePath $(if ($TestOnly) { 'editmode.log' } else { 'web-build.log' })
$arguments = @('-batchmode', '-nographics', '-projectPath', $projectPath, '-logFile', $logPath)
if ($TestOnly) {
    $testResults = Join-Path $evidencePath 'editmode-results.xml'
    $arguments += @('-runTests', '-testPlatform', 'EditMode', '-testResults', $testResults)
} else {
    if (-not $OutputPath) { $OutputPath = Join-Path $repoRoot 'public\unity' }
    $OutputPath = [System.IO.Path]::GetFullPath($OutputPath)
    $assetsPath = Join-Path $projectPath 'Assets'
    for ($dir = [IO.DirectoryInfo]::new($OutputPath); $dir; $dir = $dir.Parent) {
        if ($dir.FullName.TrimEnd('\') -eq $assetsPath -or ($dir.Exists -and ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
            throw 'Build into a separate directory outside Unity Assets without links or junctions.'
        }
    }
    $nodeExecutable = (Get-Command node -CommandType Application -ErrorAction Stop).Source
    # Select WebGL at startup so Unity references its platform-only assemblies.
    # Passing only BuildPlayerOptions.target after a standalone import is insufficient.
    $arguments += @('-buildTarget', 'WebGL', '-quit', '-executeMethod', 'JiuQuest.Combat.Editor.CombatPreviewBuild.BuildWebGL', '-jiuquestOutput', $OutputPath, '-jiuquestNode', $nodeExecutable)
}

# Keep the staging baseline in one child process until the verified build completes.
# A failed launch, failed build or canceled shell closes the pipe without authorizing cleanup.
$guard = $null
if (!$TestOnly -and $IsWindows) {
    $stage = Join-Path $assetsPath 'StreamingAssets\Bjj'
    # File.Copy(..., true) can also overwrite alternate data streams in an existing clip.
    foreach ($folder in $projectPath, $assetsPath, (Split-Path $stage), $stage) {
        if ((Test-Path -LiteralPath $folder) -and ((Get-Item -Force -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Unsafe Unity staging directory $folder."
        }
    }
    $existing = if (Test-Path -LiteralPath $stage) {
        Get-ChildItem -LiteralPath $stage -Force | Where-Object { $_.Name -match '\.glb$|^manifest\.json$' }
    }
    foreach ($file in $existing) {
        if ($file.LinkType -or @(Get-Item -LiteralPath $file.FullName -Force -Stream *).Count -ne 1) {
            throw "Preserving linked or multi-stream Unity asset $($file.Name)."
        }
    }
    $python = @(
        "$HOME\Epic Games\UE_5.9\Engine\Binaries\ThirdParty\Python3\3.13\Win64\python.exe"
        foreach ($version in 314,313,312,311) {
            "$env:LOCALAPPDATA\Programs\Python\Python$version\python.exe"
            "$env:ProgramFiles\Python$version\python.exe"
        }
    ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if ($python) {
        $previousManifest = [IO.File]::GetLastWriteTimeUtc((Join-Path $OutputPath 'build-manifest.json'))
        $startGuard = [System.Diagnostics.ProcessStartInfo]::new()
        $startGuard.FileName = $python
        $startGuard.UseShellExecute = $false
        $startGuard.CreateNoWindow = $true
        $startGuard.RedirectStandardInput = $true
        $startGuard.RedirectStandardOutput = $true
        foreach ($arg in '-I', '-B', (Join-Path $PSScriptRoot 'cleanup_unity.py')) {
            $startGuard.ArgumentList.Add($arg)
        }
        $guard = [System.Diagnostics.Process]::Start($startGuard)
        if ($guard.StandardOutput.ReadLine() -ne 'ready') {
            $guard.Dispose()
            throw 'Unity staging preflight failed. Kept previous work and did not launch Unity.'
        }
    } else {
        foreach ($file in $existing) {
            $source = Join-Path $repoRoot "public\animations\bjj\$($file.Name)"
            if ((Test-Path -LiteralPath $source) -and ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash)) {
                throw "Preserving changed Unity staging file $($file.Name)."
            }
        }
        Write-Warning 'Python unavailable. Skipping automatic Unity staging cleanup.'
    }
}

try {
    # ArgumentList passes each path literally, including paths containing spaces.
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $UnityEditor
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    foreach ($argument in $arguments) { $startInfo.ArgumentList.Add($argument) }
    $process = [System.Diagnostics.Process]::Start($startInfo)
    Write-Output "Unity PID $($process.Id). Log: $logPath"
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) {
        $reason = if ($process.ExitCode -eq 198) { ' Activate an eligible Unity Editor license before retrying.' } else { '' }
        throw "Unity exited with code $($process.ExitCode). Inspect $logPath.$reason"
    }

    if ($TestOnly) {
        if (-not (Test-Path -LiteralPath $testResults)) { throw "Unity produced no test results. Inspect $logPath." }
        [xml]$results = Get-Content -LiteralPath $testResults -Raw
        if ($results.'test-run'.result -ne 'Passed' -or [int]$results.'test-run'.total -lt 1) {
            throw "Unity tests did not pass. Inspect $testResults."
        }
        Write-Output "Unity EditMode tests passed. Results: $testResults"
    } else {
        $manifestPath = Join-Path $OutputPath 'build-manifest.json'
        if (-not (Test-Path -LiteralPath $manifestPath)) { throw "Unity produced no build manifest. Inspect $logPath." }
        $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        foreach ($key in @('loaderUrl', 'dataUrl', 'frameworkUrl', 'codeUrl')) {
            if (-not $manifest.$key) { throw "Build manifest is missing $key." }
        }
        foreach ($key in @('dataUrl', 'frameworkUrl', 'codeUrl')) {
            if ($manifest.$key -notlike '*.unityweb') { throw "Build is missing static-host decompression fallback: $key." }
        }
        & $nodeExecutable (Join-Path $repoRoot 'tools\unity_release.mjs') verify-snapshot --output (Join-Path $OutputPath 'build-source.json')
        if ($LASTEXITCODE -ne 0) { throw 'The Unity build source fingerprint does not match this checkout.' }
        Write-Output "Unity Web build complete: $manifestPath"
    }
    if ($guard -and [IO.File]::GetLastWriteTimeUtc($manifestPath) -gt $previousManifest) {
        try {
            $guard.StandardInput.WriteLine('verified')
            $guard.StandardInput.Flush()
            Write-Output $guard.StandardOutput.ReadToEnd().Trim()
            $guard.WaitForExit()
            if ($guard.ExitCode) { Write-Warning 'Unity staging cleanup did not complete.' }
        } catch {
            Write-Warning 'Could not verify Unity staging copies for cleanup.'
        }
    }
} finally {
    if ($guard) {
        $guard.StandardInput.Close()
        $guard.Dispose()
    }
}

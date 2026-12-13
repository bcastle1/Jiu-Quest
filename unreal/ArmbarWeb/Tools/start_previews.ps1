[CmdletBinding()]
param(
    [string]$EngineRoot = "$env:USERPROFILE\Epic Games\UE_5.9",
    [string]$Output = "$env:USERPROFILE\JQRuntime\ArmbarWeb59\Archive"
)
$ErrorActionPreference = 'Stop'
$projectFolder = Split-Path -Parent $PSScriptRoot
$local = Join-Path $projectFolder 'Local'
$wasm = Join-Path $Output 'Wasm'
$python = Join-Path $EngineRoot 'Engine\Binaries\ThirdParty\Python3\3.13\Win64\python.exe'
$serve = Join-Path $EngineRoot 'Engine\Platforms\Wasm\Build\Tools\web\serve.py'
foreach ($file in @($python, $serve, "$wasm\index.html", "$local\armbar.glb", "$projectFolder\Viewer\serve.mjs")) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) {throw "Missing local preview file $file"}
}
function Test-LocalScene([int]$Port, [string]$Expected) {
    try {
        $suffix = if ($Port -eq 8760) { '/' } else { '/index.html' }
        $page = Invoke-WebRequest -Uri "http://127.0.0.1:$Port$suffix" -TimeoutSec 3 -NoProxy
        return $page.StatusCode -eq 200 -and $page.Content -eq $Expected
    } catch {
        return $false
    }
}
function Start-LocalScene([int]$Port, [string]$Html, [string]$Program, [string]$Params) {
    $expected = [IO.File]::ReadAllText($Html)
    if (!(Test-LocalScene $Port $expected)) {
        $child = Start-Process -WindowStyle Hidden -PassThru -WorkingDirectory $projectFolder -FilePath $Program -ArgumentList $Params -RedirectStandardOutput "$local\$Port.log" -RedirectStandardError "$local\$Port-errors.log"
        for ($i=0; $i -lt 120; $i++) {
            Start-Sleep -Milliseconds 400
            if ($child.HasExited) { throw "Server exited. See $local\$Port-errors.log" }
            if (Test-LocalScene $Port $expected) { break }
        }
        if (!(Test-LocalScene $Port $expected)) {throw "Local server failed to respond on port $Port"}
        Write-Host "PID $($child.Id) serving 127.0.0.1 on port $Port"
    }
}
Start-LocalScene 8959 "$wasm\index.html" $python "-u `"$serve`" --bind 127.0.0.1 --root `"$wasm`" --port 8959"
Start-LocalScene 8760 "$projectFolder\Viewer\index.html" (Get-Command node.exe).Source "Viewer/serve.mjs"
Write-Host 'Unreal   http://127.0.0.1:8959/index.html'
Write-Host 'Three.js http://127.0.0.1:8760/?compare=1'

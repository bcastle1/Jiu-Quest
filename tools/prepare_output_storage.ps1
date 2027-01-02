# Prepare dedicated generated folders. Existing files, including drafts, are never opened.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Output','Armbar','Characters','Unity','Workspace')][string]$Mode,
    [string[]]$Directory = @(),
    [string]$BuildTarget,
    [string]$Platform,
    [string]$Configuration,
    [string]$EnginePython,
    [switch]$ExistingOnly,
    [switch]$Report
)

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

try {
    if (-not ('JiuQuest.OutputStorage' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace JiuQuest {
    public sealed class OutputStorage {
        public int Enabled, Already, Skipped;
        const FileAttributes Unsafe = FileAttributes.ReparsePoint | FileAttributes.Offline | FileAttributes.Encrypted;
        const uint FSCTL_SET_COMPRESSION = 0x9C040;

        [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
        static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
            uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
        static extern uint GetFinalPathNameByHandle(SafeFileHandle h, StringBuilder path, uint len, uint flags);
        [DllImport("kernel32.dll")]
        static extern bool GetFileInformationByHandleEx(SafeFileHandle h, int kind, out long attributes, int length);
        [DllImport("kernel32.dll")]
        static extern bool DeviceIoControl(SafeFileHandle h, uint code, ref short format, int size,
            IntPtr output, int length, out int returned, IntPtr overlapped);

        // Pin a directory, reject redirection and verify its type on the same handle we change.
        static bool Enable(string path) {
            using (var h = CreateFile(path, 0xC0000000, 7, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
                long info;
                if (h.IsInvalid || !GetFileInformationByHandleEx(h, 9, out info, 8) ||
                    ((FileAttributes)info & (FileAttributes.Directory | Unsafe)) != FileAttributes.Directory)
                    return false;
                var name = new StringBuilder(32768);
                uint n = GetFinalPathNameByHandle(h, name, (uint)name.Capacity, 0);
                if (n == 0 || n >= name.Capacity ||
                    !String.Equals(name.ToString(), @"\\?\" + path, StringComparison.OrdinalIgnoreCase))
                    return false;
                short format = 1; // COMPRESSION_FORMAT_DEFAULT
                int returned;
                return DeviceIoControl(h, FSCTL_SET_COMPRESSION, ref format, sizeof(short),
                    IntPtr.Zero, 0, out returned, IntPtr.Zero);
            }
        }

        static bool Protected(string name) {
            switch (name.ToLowerInvariant()) {
                case ".git": case "node_modules": case "src": case "source": case "originals":
                case "backups": case "licensed": case "onedrive": case "sdk59": return true;
                default: return false;
            }
        }

        void Visit(DirectoryInfo dir) {
            try {
                if (Protected(dir.Name) || (dir.Attributes & (Unsafe | FileAttributes.Directory)) != FileAttributes.Directory ||
                    File.Exists(Path.Combine(dir.FullName, ".git")) || Directory.Exists(Path.Combine(dir.FullName, ".git"))) {
                    Skipped++;
                    return;
                }
                if ((dir.Attributes & FileAttributes.Compressed) != 0) Already++;
                else if (Enable(dir.FullName)) Enabled++;
                else Skipped++;
                // Pre-existing child directories do not inherit a newly set parent flag.
                foreach (var child in dir.EnumerateDirectories()) Visit(child);
            } catch (IOException) { Skipped++; }
              catch (UnauthorizedAccessException) { Skipped++; }
        }

        public void Prepare(string path, bool existingOnly) {
            if (String.IsNullOrEmpty(path) || path.Length < 4 || path.Substring(1,2) != @":\" ||
                path.IndexOf(':',2) >= 0 || path.Contains("..")) { Skipped++; return; }
            var target = new DirectoryInfo(path);
            var drive = new DriveInfo(target.Root.FullName);
            if (drive.DriveType != DriveType.Fixed || drive.DriveFormat != "NTFS" ||
                target.Parent == null || target.Parent.Parent == null ||
                target.Parent.FullName.Equals(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                                              StringComparison.OrdinalIgnoreCase) ||
                target.FullName.Equals(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                                       StringComparison.OrdinalIgnoreCase)) { Skipped++; return; }
            if (existingOnly && !target.Exists) return;
            foreach (var part in target.FullName.Substring(3).Split('\\')) {
                if (Protected(part)) { Skipped++; return; }
            }
            // Check ancestors before creating anything. A file, junction or cloud placeholder stops here.
            var current = target.Root;
            foreach (var part in target.FullName.Substring(3).Split('\\')) {
                current = new DirectoryInfo(Path.Combine(current.FullName, part));
                if (!current.Exists) {
                    if (existingOnly) return;
                    current.Create();
                }
                current.Refresh();
                if ((current.Attributes & (Unsafe | FileAttributes.Directory)) != FileAttributes.Directory) {
                    Skipped++; return;
                }
            }
            Visit(current);
        }
    }
}
"@
    }

    $storage = New-Object JiuQuest.OutputStorage
    $paths = @()
    if ($Mode -in 'Armbar','Characters','Workspace') {
        foreach ($project in 'ArmbarWeb','JiuQuestCharacters') {
            if (($Mode -eq 'Characters' -and $project -ne 'JiuQuestCharacters') -or
                ($Mode -eq 'Armbar' -and $project -ne 'ArmbarWeb')) { continue }
            $base = Join-Path $repo "unreal\$project"
            if (!(Test-Path -LiteralPath "$base\$project.uproject" -PathType Leaf)) { continue }
            foreach ($part in 'Intermediate','Binaries','Saved','DerivedDataCache') { $paths += "$base\$part" }
            if ($project -eq 'ArmbarWeb') {
                $paths += "$base\Local\Films", "$base\Content\Playback"
            } else {
                $paths += "$repo\tmp\unreal-pilot", "$repo\tmp\unreal-local-app"
            }
        }
    }
    if ($Mode -in 'Unity','Workspace') {
        $paths += "$repo\tmp\unity"
        $base = Join-Path $repo 'unity\JiuQuestCombat'
        if (Test-Path -LiteralPath "$base\Assets" -PathType Container) {
            foreach ($part in 'Library','Temp','Logs','obj') { $paths += "$base\$part" }
        }
    }
    if ($Mode -eq 'Workspace') {
        $paths += "$repo\tmp", "$repo\dist"
        # The Unity restore checks for a valid existing player before replacing it.
        if (Test-Path -LiteralPath "$repo\public\unity\build-manifest.json") { $paths += "$repo\public\unity" }
    }
    if ($Mode -eq 'Output') { $paths = $Directory }
    foreach ($path in $paths) {
        try { $storage.Prepare($path, $ExistingOnly.IsPresent) }
        catch { $storage.Skipped++ }
    }
    if ($Report) { $storage }
    elseif ($storage.Skipped) { Write-Warning "JiuQuest skipped compression on $($storage.Skipped) folders. Files are preserved." }
} catch {
    Write-Warning 'JiuQuest could not enable NTFS compression. The build can continue with uncompressed files.'
}

# Native Build.bat launches this step from the active UnrealBuildTool process.
# A full web package uses one outer check after cooking and staging instead.
if ($Mode -eq 'Armbar' -and $BuildTarget -and !$env:JQ_PACKAGE_IN_PROGRESS) {
    try {
        $helper = Join-Path $repo 'unreal\ArmbarWeb\Tools\native_cleanup.py'
        if (!(Test-Path -LiteralPath $helper -PathType Leaf) -or
            !(Test-Path -LiteralPath $EnginePython -PathType Leaf)) { return }
        $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
        for ($i = 0; $i -lt 6 -and $owner.ParentProcessId; $i++) {
            $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($owner.ParentProcessId)"
            if ($owner.Name -eq 'UnrealBuildTool.exe' -or
                ($owner.Name -eq 'dotnet.exe' -and $owner.CommandLine -match 'UnrealBuildTool\.dll')) {
                & $EnginePython -I -B $helper observe $owner.ProcessId $BuildTarget $Platform $Configuration
                break
            }
        }
    } catch {
        Write-Warning 'Could not verify the Unreal build owner. Keeping compiler files.'
    }
}

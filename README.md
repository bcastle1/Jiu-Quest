# JiuQuest render and build verification

Windows NTFS · Unreal Engine 5.9 · ArmbarWebEditor Win64 Development
[Source commit on GitHub](https://github.com/bcastle1/Jiu-Quest/commit/39b485d53f583df9cf1c8344260176167aa694a1)

## Results

The clean native build succeeded. The editor rendered both Guillotine Choke roles at 1280 × 720. FFmpeg encoded two silent H.264 movies with 97 frames each at 24 fps and two WebP posters. Both videos decoded with visible motion.

| Output | Uncompressed allocation | On disk | Saved |
| --- | ---: | ---: | ---: |
| Build and editor files | 2.801 GB | 1.020 GB | 1.781 GB |
| Both raw captures | 715.16 MB | 292.68 MB | 422.48 MB |
| Total compression | 3.516 GB | 1.313 GB | 2.204 GB |

Windows enabled compression on 122 of 128 build and editor files. The six files created before the prebuild step totaled 7,486 bytes. Both raw captures inherited compression. After flushing pending writes, two Windows allocation checks agreed. Compression reduced the space used by 62.7%.

The comparison uses 4 KiB NTFS allocation units and decimal GB. It excludes private source copies, shared caches, and changes in free space caused by other processes. The earlier snapshots taken before Windows finished writing data are retained for comparison.

## Cleanup and preservation

The normal installer rejected a deliberately unverified local draft before making any replacements. Its hash and all four staged outputs remained intact. In the isolated installation it removed only four temporary copies matching the corresponding files on [GitHub main](https://github.com/bcastle1/Jiu-Quest/tree/39b485d53f583df9cf1c8344260176167aa694a1/public/assets/unreal-studies), freeing 2.92 MB. The combined space avoided was 2.207 GB. The isolated project, outputs and render logs occupy about 1.34 GB.

SHA-256 checks matched for the 103 playback inputs, original assets, both raw captures, and final files. No website or repository content was published.

## Reproducing this verification

The figures above were recorded immediately after the test. Use a fresh private directory and the source commit linked above. The file inventory in recovery.json identifies the exact source, configuration, output storage helper, and published playback assets. Verify their SHA-256 digests after decompressing the study assets.

1. Build the ArmbarWebEditor Win64 Development target in Unreal Engine 5.9. Keep all generated build folders isolated from working projects.
2. Use the Guillotine Choke study and the matching wardrobe, with only that take in the private Playback directory. Use the study capture command with -JQCapture and -JQTake=guillotine-choke.
3. Encode the fighter and opponent captures with the tracked study encoder. Check both videos with FFprobe and decode all frames. Keep the original raw frames private.
4. For cleanup testing, use a separate destination containing only GitHub-verified copies. Confirm the installer rejects a changed draft and that all input and retained output hashes remain intact.

This archive contains the verification record and recovery information for the published inputs. Test footage, raw frames, working files, logs, local paths and rebuildable Unreal binaries remain outside Git.

# Authenticated YouTube sections verification

The authenticated native provider stores metadata and bounded selected sections, with no retained full-source video. The operator cookie seed remains outside Git; a private copy is removed after each operation.

## Review and regression checks

Five specialist scopes were reviewed: access/session authorization; input/subprocess/SSRF safety; secret/data privacy; state/concurrency; configuration/dependencies. The crop-upscale finding was fixed by comparing each camera crop with its output pane before encoding. Rotation and non-square pixels are conservatively rejected for 4K, as are background layouts. Production cookie access and the host lock sandbox/boot ownership were corrected. Ordinary abort/cleanup, stale-to-private metadata before and after acquisition, and incoming transfer caps have regression coverage. Live testing also exposed M4A audio being mislabeled as Matroska. The adapter now verifies its container and passes the allowed MOV/Matroska demuxer to transcription. A second regression preserves requested-window transcript coverage across multiple bounded audio chunks. Both regressions were observed failing before their fixes and passing afterward. Abrupt process termination relies on systemd PrivateTmp and control-group teardown.

`pnpm check` with the working ffmpeg-full PATH: 431 tests passed, 62 skipped; build passed. Real-media selected-section integration passed separately. `pnpm benchmark` reported all five fixtures passed. Wrangler deployment dry run passed.

## Droplet benchmark

Existing 2 CPU / 2 GB droplet, transient service limited to CPUQuota=150%, MemoryMax=1100M, service identity and PrivateTmp. Source `aqz-KE-bpKQ`, selected interval 120–125 seconds, genuine 3840×2160 input.

- Acquisition: 60.405 seconds, section duration 5.021 seconds.
- Acquisition plus render: 83.065 seconds (render about 22.660 seconds).
- Output: 12,295,962 bytes, 3840×2160, 5.013 seconds, video and audio verified with ffprobe.
- Peak cgroup memory: 856.5 MiB; CPU time: 105.117 seconds; swap peak: zero; successful exit.
- Section disposal completed. Actual-media checks rejected portrait output from the landscape source and a half-size region requested as full 4K. A separate real MOV display-matrix fixture verified rejection of a 90-degree rotated 4K source.

This establishes a five-second functional/resource benchmark, not a concurrency or maximum-duration certification. Longer intervals remain subject to bounded transfer and render deadlines. Cookie sessions may expire and require protected operator renewal.

## Production

Manual Worker release `e5e2b276-4953-478e-942e-3dfe34194a06` and reviewed native candidate activated. Automatic build repair is not claimed. Production browser verification passed: temporary Pro account sign-in, user YouTube URL import (201), verified source frame, selected 120–240 second analysis (202), real Whisper moments, clip rendering, authenticated download (200). FFprobe verified H.264 1080×1920 video, AAC audio, 15.167 seconds and 5,588,775 bytes. Temporary Auth identity deletion succeeded. Before deletion, the source audit found zero retained source files. After deletion, account/project/source/clip rows and section/render/Whisper scratch counts were all zero.

The public browser flow above tested 1080p. Genuine 4K was tested by the separate bounded acquisition/render benchmark and actual-media crop guards; maximum-duration and concurrent 4K browser flows are not certified by this run.

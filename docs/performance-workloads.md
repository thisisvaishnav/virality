# Virality performance audit

Baseline: 3efb0cb2. Candidate: f8f0869 on perf/workload-efficiency. The changes keep the homepage layout, reduced-motion behavior, authenticated API flow, and video output contracts. They do not turn on production media processing.

## Results

Medians, with the observed range in brackets. Each row has five runs per side. Chrome runs used fresh contexts and alternated builds on the same MacBook Air M2. Host load varied. Browser fixtures used the shipped Vite bundles on localhost, not a live CDN or customer data.

| Workload | Before | After | What improved |
| --- | ---: | ---: | --- |
| Desktop homepage reveal, renderer main-thread task time | 4.01 s [3.92–4.49] | 2.91 s [2.74–2.96] | 27% less task time; same animation schedule |
| Mobile homepage reveal, renderer main-thread task time | 1.68 s [1.65–1.77] | 1.34 s [1.30–1.47] | 21% less task time |
| Desktop homepage, encoded resource bodies during the run | 983,702 B | 830,163 B | 15.6% fewer bytes |
| Mobile homepage, encoded resource bodies during the run | 1,128,418 B | 924,913 B | 18.0% fewer bytes |
| Local Worker shell, elapsed for 1,200 requests | 375.8 ms [336.4–384.9] | 24.2 ms [23.5–25.8] | 15.5× faster on this path |
| Local Worker shell, process CPU for 1,200 requests | 735.1 ms [683.5–783.1] | 43.1 ms [42.2–45.1] | 94.1% less CPU |
| Local Worker shell, peak process RSS | 364 MiB [363–374] | 121 MiB [121–133] | 67% lower peak in this sustained test |

The Worker benchmark includes response creation, reading the body, matching status/body, and waiting for request cleanup. Both sides made 1,800 fixture asset requests and returned the same body-byte total with no errors. API/database initialization went from 1,200 to zero. A stub client was injected, so these are local Worker-handler costs, not Cloudflare billing, Postgres query latency, or WAN latency.

A separate Chrome CPU profile attributed the largest baseline JS hot spots to the pixel renderer and its per-cell wave calculation. The new renderer draws a full resting frame once and updates only pixels whose color changes. Over 95 identical idle ticks on the desktop canvas, clear/fill calls fell from 1,536,620 to 5,353 (99.65% fewer; 287× less draw work, excluding the first paint in both runs). The first paint costs 16,252 calls. This is **not** a CPU or end-to-end speedup of that size. Final-build idle task-time ranges overlap. Desktop and mobile retained JavaScript heap ranges also overlap; no browser RAM reduction is established. The desktop post-GC median was about 94 KB higher, and native canvas memory was not measured.

The original surfer still used 245,047 B. It is now 90,384 B at full desktop resolution and 40,418 B at 960 px for mobile. Together the two assets use 46.6% less disk space than the original single image. Those are preview assets, not generated video storage. Desktop WebP measured 40.78 dB PSNR against the JPEG at the same resolution. With animation disabled and the link throttled to 60 ms RTT / 750 kB/s, an **isolated image-change** test measured desktop LCP at 1.176 s [1.164–1.184] → 0.696 s [0.692–0.740]. Mobile LCP ranges overlapped; the combined browser run above measures CPU and bytes, not end-to-end LCP.

## Clip workload: what we did not keep

The 90-second NASA speech fixture produced a real 28.24-second portrait clip with Whisper captions. Five alternating pairs moving FPS normalization before scaling produced identical decoded video/audio and identical 3,784,906-byte files. Median FFmpeg wall time was 5.06 s → 4.64 s, with wide, overlapping ranges (4.13–6.37 s vs. 3.64–22.86 s) on a busy host. That filter change was not kept. A separate Rust-versus-Node rerun again found most export time inside FFmpeg, not orchestration. No production clip speedup, clip storage, or media bandwidth reduction is claimed.

Next media measurements should separate cold processing from transcript-cache extensions, identical rerenders, and range downloads. The highest leverage candidates are reusing already covered transcript intervals without changing scoring and streaming clip bytes without making whole-file buffers. Measure those separately on an isolated native worker, with decoded output and retention/access behavior checked. Production upload and arbitrary YouTube export were not benchmarked.

## Reproduce and prevent regressions

Build the baseline and candidate first. The browser driver runs real static assets and uses a local public-config fixture; the Worker driver uses local bindings. Run the profiler separately from timing.

    pnpm exec tsx scripts/benchmark-homepage.mts ../baseline/dist/client ./dist/client 5 1440
    pnpm exec tsx scripts/benchmark-homepage.mts ../baseline/dist/client ./dist/client 5 390
    pnpm exec tsx scripts/benchmark-worker-shell.mts ../baseline 1200
    pnpm exec tsx scripts/benchmark-worker-shell.mts . 1200
    pnpm check
    pnpm test:e2e --skip-build

Alternate the Worker command order for five pairs. For a separate Chrome profile, set VIRALITY_PROFILE_DIR and use one pair. Regression checks compare incremental pixel frames to full paints, cap idle drawing operations, enforce the 50 KB mobile preview budget, and assert that known browser shells do not construct an API client while authenticated and unknown routes keep their existing behavior.

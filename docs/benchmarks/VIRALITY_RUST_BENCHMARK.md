# Virality Rust clipping benchmark

**Recommendation: keep the current Node orchestration for now.** The Rust port sped up transcript ranking by **27.1%**, but saved only **2.44 ms** on that stage. The browser median was **6.913 s with Node vs. 7.005 s with the Rust stages**. The Rust median was 0.092 s slower (1.33%), inside the observed run-to-run spread. This was not a measurable end-to-end improvement or an accuracy improvement.

## What Virality takes today

Current code: native-media draft at commit \`fccc70b\`. Five separate local Chromium runs before the Rust comparison. The first 90 seconds of an existing NASA Earth Observations speech sample were transcoded to 640×360, uploaded, analyzed with local English base Whisper, and used to export one 28.24-second vertical clip at 720×1280.

| Phase | Current median [min–max], seconds |
|---|---:|
| Upload and probe | 0.212 [0.206–0.318] |
| Get Clips → visible first moment | 3.463 [3.421–3.938] |
| Generate → first MP4 ready | 3.866 [3.365–3.868] |
| First download | 0.106 [0.104–0.142] |
| **Get Clips → downloaded MP4** | **7.439 [6.897–7.950]** |

The last row excludes the earlier upload, human decision time, and later verification edits. These are local results, not production latency. The current Cloudflare Worker does not supply a verified real-video baseline.

## Paired comparison

Both sides used the same uploaded file, fresh local schemas, Chromium, Whisper model, caption and crop settings, H.264 via [FFmpeg libx264](https://ffmpeg.org/ffmpeg-codecs.html#libx264_002c-libx264rgb) at \`veryfast\`/CRF 22, AAC, and FFmpeg/FFprobe. Five trials per side, alternating the order across pairs. Rust replaced **local-upload moment ranking** and **captioned MP4/VTT export** in benchmark-only ports. The application, job ledger, speech model, and native codec did not change. The Rust browser path includes the cost of starting its subprocesses and returning their files to Node. No external provider calls or concurrent timed variants.

| Browser phase | Node median [min–max], seconds | Rust stages median [min–max], seconds |
|---|---:|---:|
| Upload and probe | 0.212 [0.203–0.213] | 0.205 [0.199–0.212] |
| Get Clips → visible first moment | 3.442 [3.436–3.925] | 3.437 [3.430–3.538] |
| Generate → first MP4 ready | 3.362 [3.357–3.368] | 3.374 [3.358–3.873] |
| **Get Clips → downloaded MP4** | **6.913 [6.899–7.396]** | **7.005 [6.896–7.442]** |

Rust finished faster in 2/5 paired browser trials. Paired Rust-minus-Node differences ranged from -13 to +543 ms. Five pairs on one Mac do not establish a difference below that noise or guarantee a result on a production host. The browser polls clip status every 200 ms, so these user-visible timings should not be treated as codec timings.

### What's fast and what's expensive

| Isolated operation | TypeScript/Node median [min–max] | Rust median [min–max] |
|---|---:|---:|
| Rank one saved 152-cue transcript | 9.013 [8.757–9.051] ms | 6.569 [6.514–7.472] ms |
| Export synthetic-6s-720p-watermark | 0.719 [0.622–0.733] s | 0.708 [0.695–0.759] s |
| Export nasa-speech-28.24s-720p | 3.870 [3.678–4.048] s | 3.890 [3.853–4.061] s |
| Export nasa-speech-15s-1080p | 4.420 [4.255–4.504] s | 4.474 [4.330–4.883] s |

Ranking used seven paired batches of 100 calls per side, 30 untimed warm-ups per process, with JSON and startup excluded. Each batch checked the output count. The export microbenchmark used five paired runs per case after one warm-up on each side. It includes FFmpeg, FFprobe, VTT creation, and local output writes, but not speech recognition or the web app. In the 28.24-second case the Rust worker spent about **97.2%** of its measured export wall time waiting for the FFmpeg child. That child includes decode, scaling, subtitle burn-in, and encoding. We did not attribute all of it to the H.264 codec alone.

Mac hardware: Apple M2, 8 logical cores, 16 GiB; Node v25.9.0, Rust 1.100.1 release, FFmpeg 9.1. Ambient Mac load was uncontrolled; sides were interleaved. This is a native, offline benchmark, not a throughput or production concurrency test. A preflight checksum assertion initially expected the older FFmpeg streamhash layout; the harness was corrected for FFmpeg 9.1 before the reported runs.

## Accuracy and output verification

- **Ranking.** All 10 transcript cases matched field for field, including clip boundaries, order, overall score, and the five subscores. The 152-cue input produced 16 candidates on both sides. On the older editorial reference for the zero-gravity workout, both engines ranked 238.68–256.52 seconds second. It covered 11.00 of 15.20 reference seconds (72.37% coverage, 49.91% interval IoU). The cycling highlight matched the previous chosen interval exactly on both, but that reference was not an independent annotation. This is parity evidence, not a blind accuracy study. Unicode boundary behavior is not exhaustive: a JavaScript UTF-16 truncation can split a supplementary character, while this Rust port retains whole characters.
- **Rendering.** All 15 timed export pairs matched on decoded video/audio and had identical VTT. 15/15 pairs were also byte-identical MP4 files. The harness decoded warm-up outputs and any outputs that did not match the reference file hash. Probes checked H.264/AAC, dimensions, and duration.
- **Browser.** 10/10 A/B runs succeeded. Across the 10 first downloads there were 1 distinct MP4 hashes, 1 distinct VTT hashes, and 1 distinct selected intervals. Every run checked the caption change after a 125 ms trim and fully decoded the edited MP4.
- **Speech recognition.** Both ran the same Whisper model. This study did not measure word-error rate against an independently transcribed corpus. No recognition improvement is shown.

## What to do next

1. Keep the Node application and don't merge a language rewrite for speed. Measure hardware encoding on the eventual production host at a matched visual-quality and bitrate target. On this Mac, [Apple VideoToolbox](https://developer.apple.com/documentation/VideoToolbox) is a sensible experiment, not a measured result. [FFmpeg's benchmark options](https://ffmpeg.org/ffmpeg.html) can isolate codec and filter changes.
2. Benchmark reusing a warm [whisper.cpp](https://github.com/ggml-org/whisper.cpp) model separately, with identical audio and transcript checks. For editorial improvements, label enough representative videos to compare recall at three and boundary overlap against blind picks.
3. The Rust port is a local prototype. It does not replace the web app, auth, trial accounting, provider-captions ranking, or the speech model. Don't expose its local file-path interface as a public API.

## Reproduce

From the benchmark branch root, use a disposable local Postgres and the same FFmpeg build, Chromium, private test sample, model, and cue files. Set \`PATH\` so a libass-enabled FFmpeg resolves first. Production credentials, media, model weights, and transcripts are not committed.

\`\`\`sh
cargo build --manifest-path engine/rust-clip/Cargo.toml --release --locked
cargo test --manifest-path engine/rust-clip/Cargo.toml --locked
cargo clippy --manifest-path engine/rust-clip/Cargo.toml --all-targets -- -D warnings
VIRALITY_BENCH_MOMENT_CUES=/path/to/saved-cues.json pnpm exec tsx engine/test/rust-moments-parity.ts
python3 engine/test/rust-rank-bench.py /path/to/selection-input.json
VIRALITY_BENCH_SPEECH=/path/to/earth-90.mp4 VIRALITY_BENCH_CUES=/path/to/whisper-output.json pnpm exec tsx engine/test/rust-render-bench.ts
pnpm vite build
# Set TEST_DATABASE_URL, CHROME_PATH, WHISPER_BIN, WHISPER_MODEL_PATH, and VIRALITY_STT_SAMPLE.
python3 engine/test/rust-browser-bench.py --pairs 5 --output /tmp/virality-browser.json
\`\`\`

[Raw browser trials](rust-clip-engine/browser.json) · [Baseline](rust-clip-engine/baseline.json) · [Export trials](rust-clip-engine/render.json) · [Rank timings](rust-clip-engine/rank.json) · [Parity outputs](rust-clip-engine/momentParity.json)

Ranking input also included the [NASA space-exercise sample](https://www.nasa.gov/video-detail/space-station-live-designing-an-exercise-program-for-space/). Poteto's Explain the Number rule separated ranking from actual user wait. Prove It Works required full playback decode and matching captions, not just a completed job or existing file.

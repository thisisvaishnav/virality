# 0004: Run upload transcription offline in the Node media runtime

## Decision

Use whisper.cpp behind the existing SpeechToText port. Configure the
operator-owned binary with `WHISPER_BIN` (default `whisper-cli` on PATH)
and a readable local GGML model with `WHISPER_MODEL_PATH`. The model and
binary are never downloaded by the app. Report disabled/unavailable
transcription without failing startup or invalidating the audio-only
fallback. Once configured, a processing error fails the job through the
existing refund path; silence or no decodable speech is not an error.

Only the Node runtime receives this adapter. The authorized source resolver
continues to own source paths and Account/Workspace scope. FFmpeg extracts
16 kHz mono signed PCM WAV with a local-file protocol and the approved
container demuxer. Invoke native programs directly without a shell. Read
whisper.cpp JSON segment offsets in milliseconds, validate and sort them,
and add the extraction start time to yield source-relative seconds. Do not
guess timings inside a segment. Caption rendering converts source-relative
cues to clip-relative timestamps exactly once, after final edits.

Bound long work by transcribing one chunk at a time, deleting temporary
private files in both success and failure paths, limiting file sizes and
timeouts, and aborting child processes on cancellation. Report chunk progress
only within the existing transcribing stage. Keep the existing queue status
values, retries, accounting, minute refunds, and retention policies.
Configured model sizes, available languages, and quality are operator
choices; English-only model weights do not supply multilingual recognition.

## Verification

Use a local executable fixture for normal tests. Gate actual recognition
behind `VIRALITY_REAL_STT=1`; it requires a locally stored model and speech
fixture. No test downloads models, videos or tools. Hosted runtimes,
live YouTube and remote storage are outside this decision.

Use 60-second core chunks and three seconds of neighbor context. Keep the
segment from the chunk containing its midpoint and discard overlapping
duplicates. At most two native transcription jobs run at a time per
adapter. A single chunk has a two-minute subprocess budget; a job is
bounded to 30 minutes of elapsed work and a four-hour source window.
Scratch space is capped per chunk and released before the next chunk.
For selected subranges, short context margins are not stored or billed.

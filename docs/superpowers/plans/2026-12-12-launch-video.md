# Virality Launch Video Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Render a website-ready launch MP4 that shows one click turning a playing source video into several playing portrait clip previews.

**Architecture:** Produce frames with real video footage composited into a charcoal and lime motion graphic based on the landing page. Use a temporary local render script, then deliver only the encoded video and poster image in `public/videos/`; leave the running site unchanged.

**Tech Stack:** Python 3, Pillow, bundled FFmpeg from `imageio-ffmpeg`, H.264 MP4, PNG poster.

**Spec:** `docs/superpowers/specs/2026-12-12-launch-video-design.md`

## Global Constraints

- One visible press of **Generate clips** on a prefilled Configure surface.
- Outputs are clip previews for review, with moving footage inside all frames.
- Charcoal and lime visual style; no numerical virality claims.
- Silent, captioned, looping 16:9 MP4 and poster frame.
- Do not change the live website in this pass.

## Review Focus

- First-time viewing without sound: the source-to-clips transformation remains clear from picture and short text.
- Playing source footage: at least two sampled source frames differ visibly.
- Playing output footage: at least two sampled frames in each preview differ visibly.
- Product accuracy: the click occurs after the source has entered a prefilled Configure view; outputs are labeled as previews, not published posts.
- Website delivery: MP4 decodes as H.264 16:9 and the poster matches a clean representative frame.

---

### Task 1: Select and prepare footage

**Files:**
- Read: available local source MP4 and generated clip samples
- Create: temporary working files outside the repository

**Interfaces:**
- Consumes: local media and the approved design
- Produces: verified source and output segments for Task 2

- [x] Inspect candidate footage and metadata; select a coherent source with three distinct moments.
- [x] Extract representative frames and verify the source and output windows contain actual motion.
- [x] Record any footage attribution needed for final delivery.

### Task 2: Render the launch video

**Files:**
- Create: `public/videos/virality-launch.mp4`
- Create: temporary render script outside the repository

**Interfaces:**
- Consumes: Task 1 footage segments
- Produces: 16:9 H.264 silent video with one click and three playing clip previews

- [x] Render a short lower-bitrate preview of the five planned beats; check the source, click, and outputs are legible.
- [x] Fix any framing or pacing issues found in that preview.
- [x] Render the full 24-second MP4 at 1280 × 720, 30 fps, H.264, without an audio track.

### Task 3: Poster and final verification

**Files:**
- Create: `public/videos/virality-launch-poster.png`

**Interfaces:**
- Consumes: Task 2 MP4
- Produces: verified MP4 and poster for website use

- [x] Extract a poster from a frame that visibly shows the product and generated previews.
- [x] Verify codec, dimensions, duration, silent track, and decode of the entire MP4.
- [x] Inspect frames at each beat and confirm motion in the source and all three output previews.
- [x] Check the deliverables exist and report their paths and any attribution.

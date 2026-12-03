# Virality homepage and clip studio

## Audience and purpose

Creators and video editors reuse an existing YouTube video to make short social posts. The homepage explains the result and sends visitors into the working studio. Every Generate video link opens /dashboard.

## Approaches

A feature-first homepage would give the tools equal prominence. The proposed demo-led homepage shows one source moment becoming a finished short before explaining individual tools. The user confirmed the YouTube-only workflow and dashboard destination.

## Homepage

At /, pair the headline “Turn one long video into ready-to-post shorts” with a representative source and portrait preview. Label illustrative material as an example. Follow it with a three-step walkthrough, an “Everything you need to go viral” section demonstrating clip discovery, caption styles and layout choices, concise FAQs grounded in supported behavior, and a final Generate video link. Keep the preview legible on mobile and the action reachable by keyboard.

## Dashboard

At /dashboard, accept a YouTube link and a duration preference. Show suggested moments with timestamps and a short excerpt. Selecting one opens its editor. Let the creator edit timed caption text, choose a subtitle style, and adjust the layout. Preview the selected clip, then render and download an MP4 that includes those edits. Support returning to suggestions. Distinguish analysis, rendering, completion and recoverable failures. Keep edits available after a failed export.

## Implementation boundaries

Reuse the existing planning, caption, media and FFmpeg code. Keep the source workflow YouTube-only. Keep scheduling and MCP outside this release. Public sharing, thumbnails and predictive scores are outside the confirmed core workflow. Use only available media for background layouts and document supported choices in the interface. Verify both routes, link validation, clip selection and that exported frames reflect caption and layout edits.

export function renderEngineStudioHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Virality Hook & Video Split Engine</title>
  <style>
    :root {
      --bg: #0c0d10;
      --panel: #15171d;
      --panel-2: #1c1f27;
      --border: #2a2e39;
      --text: #f3f5f8;
      --muted: #98a1b2;
      --accent: #c5fa52;
      --accent-dark: #101407;
      --danger: #ff6b6b;
      --warn: #f5b942;
      --radius: 12px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .wrap {
      max-width: 1120px;
      margin: 0 auto;
      padding: 28px 20px 64px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 24px;
    }
    h1 {
      font-size: 1.5rem;
      margin: 0;
      letter-spacing: -0.02em;
    }
    .sub { color: var(--muted); font-size: 0.92rem; margin: 4px 0 0; }
    .pills { display: flex; gap: 8px; flex-wrap: wrap; }
    .pill {
      font-size: 0.78rem;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--panel-2);
      border: 1px solid var(--border);
      color: var(--muted);
    }
    .pill.ok { color: var(--accent); border-color: rgba(197, 250, 82, 0.35); }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px;
      margin-bottom: 20px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 14px;
    }
    label {
      display: block;
      font-size: 0.82rem;
      color: var(--muted);
      margin-bottom: 6px;
      font-weight: 600;
    }
    input[type="text"],
    input[type="number"],
    select,
    textarea {
      width: 100%;
      background: var(--panel-2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 0.92rem;
      font-family: inherit;
    }
    input[type="file"] {
      width: 100%;
      background: var(--panel-2);
      color: var(--muted);
      border: 1px dashed var(--border);
      border-radius: 8px;
      padding: 9px 12px;
      font-size: 0.88rem;
    }
    textarea { min-height: 76px; resize: vertical; }
    .row-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 16px;
      align-items: center;
    }
    button, .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      border: 0;
      border-radius: 8px;
      padding: 11px 18px;
      font-size: 0.92rem;
      font-weight: 700;
      cursor: pointer;
      text-decoration: none;
      transition: transform 0.08s ease, opacity 0.15s ease;
    }
    button:active, .btn:active { transform: translateY(1px); }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .btn-primary { background: var(--accent); color: var(--accent-dark); }
    .btn-secondary {
      background: var(--panel-2);
      color: var(--text);
      border: 1px solid var(--border);
    }
    .status-box {
      display: none;
      margin-top: 16px;
      padding: 14px;
      border-radius: 10px;
      background: var(--panel-2);
      border: 1px solid var(--border);
    }
    .status-box.visible { display: block; }
    .bar-track {
      height: 8px;
      border-radius: 999px;
      background: #0c0d10;
      overflow: hidden;
      margin-top: 8px;
    }
    .bar-fill {
      height: 100%;
      width: 0%;
      background: var(--accent);
      transition: width 0.25s ease;
    }
    .warning {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: 8px;
      background: rgba(245, 185, 66, 0.12);
      border: 1px solid rgba(245, 185, 66, 0.4);
      color: var(--warn);
      font-size: 0.88rem;
    }
    .error {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: 8px;
      background: rgba(255, 107, 107, 0.12);
      border: 1px solid rgba(255, 107, 107, 0.4);
      color: var(--danger);
      font-size: 0.88rem;
    }
    .results-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 14px;
    }
    .clips-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(310px, 1fr));
      gap: 16px;
    }
    .clip-card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .clip-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .badge {
      font-size: 0.75rem;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 6px;
      background: var(--panel-2);
      border: 1px solid var(--border);
      color: var(--accent);
      text-transform: uppercase;
    }
    .hook-title {
      font-size: 1.02rem;
      font-weight: 700;
      margin: 0;
    }
    .meta-line {
      font-size: 0.82rem;
      color: var(--muted);
    }
    video {
      width: 100%;
      max-height: 360px;
      border-radius: 8px;
      background: #000;
    }
    .clip-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: auto;
    }
    .check-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 12px;
      font-size: 0.88rem;
      color: var(--muted);
    }
    .check-row input { width: auto; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>YouTube Hook &amp; Video Split Engine</h1>
        <p class="sub">Generate viral YouTube hooks, split videos into short clips with FFmpeg, and download MP4 + VTT captions.</p>
      </div>
      <div class="pills" id="healthPills">
        <span class="pill">Checking engine...</span>
      </div>
    </header>

    <form class="card" id="engineForm">
      <div class="grid">
        <div>
          <label for="youtubeUrl">YouTube URL (hooks + auto-download if yt-dlp installed)</label>
          <input id="youtubeUrl" name="youtubeUrl" type="text" placeholder="https://www.youtube.com/watch?v=..." />
        </div>
        <div>
          <label for="videoFile">Upload Video File (MP4, MOV, WebM)</label>
          <input id="videoFile" name="video" type="file" accept="video/*" />
        </div>
      </div>

      <div class="grid" style="margin-top: 14px;">
        <div>
          <label for="title">Custom Title / Topic (optional)</label>
          <input id="title" name="title" type="text" placeholder="e.g. How to double Shorts retention" />
        </div>
        <div>
          <label for="aspectRatio">Split Aspect Ratio</label>
          <select id="aspectRatio" name="aspectRatio">
            <option value="9:16" selected>9:16 Vertical (Shorts / Reels)</option>
            <option value="1:1">1:1 Square</option>
            <option value="16:9">16:9 Landscape</option>
            <option value="original">Original Aspect</option>
          </select>
        </div>
        <div>
          <label for="hookStyle">Hook Style</label>
          <select id="hookStyle" name="hookStyle">
            <option value="auto" selected>Auto (best match per segment)</option>
            <option value="contrarian">Contrarian</option>
            <option value="curiosity_gap">Curiosity Gap</option>
            <option value="question">Question</option>
            <option value="numbered">Numbered Steps</option>
            <option value="story">Story Tension</option>
            <option value="authority">Authority Rule</option>
          </select>
        </div>
        <div>
          <label for="maxClips">Max Clips / Hooks</label>
          <input id="maxClips" name="maxClips" type="number" min="1" max="20" value="5" />
        </div>
        <div>
          <label for="minDurationSec">Min Clip Seconds</label>
          <input id="minDurationSec" name="minDurationSec" type="number" min="5" max="180" value="15" />
        </div>
        <div>
          <label for="maxDurationSec">Max Clip Seconds</label>
          <input id="maxDurationSec" name="maxDurationSec" type="number" min="8" max="300" value="45" />
        </div>
      </div>

      <div style="margin-top: 14px;">
        <label for="rawTranscript">Optional Transcript / SRT / VTT (auto-fetched for YouTube if available)</label>
        <textarea id="rawTranscript" name="rawTranscript" placeholder="Paste SRT, VTT, or plain transcript text if your video has no YouTube captions..."></textarea>
      </div>

      <label class="check-row">
        <input id="includeHookOverlay" name="includeHookOverlay" type="checkbox" checked />
        Embed hook as opening subtitle cue in split MP4 &amp; VTT files
      </label>

      <div class="row-actions">
        <button type="submit" class="btn-primary" id="runBtn">Generate Hooks &amp; Split Video</button>
        <button type="button" class="btn-secondary" id="hooksOnlyBtn">Generate Hooks Only</button>
      </div>

      <div class="status-box" id="statusBox">
        <div id="statusText">Starting...</div>
        <div class="bar-track"><div class="bar-fill" id="progressBar"></div></div>
        <div id="feedbackMsg"></div>
      </div>
    </form>

    <section id="resultsSection" style="display: none;">
      <div class="results-head">
        <div>
          <h2 style="margin: 0; font-size: 1.2rem;" id="resultsTitle">Results</h2>
          <div class="meta-line" id="resultsMeta"></div>
        </div>
        <a id="downloadAllLink" class="btn btn-primary" style="display: none;" href="#">Download All Clips (.zip)</a>
      </div>
      <div class="clips-grid" id="resultsGrid"></div>
    </section>
  </div>

  <script>
    const healthPills = document.getElementById("healthPills");
    const form = document.getElementById("engineForm");
    const runBtn = document.getElementById("runBtn");
    const hooksOnlyBtn = document.getElementById("hooksOnlyBtn");
    const statusBox = document.getElementById("statusBox");
    const statusText = document.getElementById("statusText");
    const progressBar = document.getElementById("progressBar");
    const feedbackMsg = document.getElementById("feedbackMsg");
    const resultsSection = document.getElementById("resultsSection");
    const resultsTitle = document.getElementById("resultsTitle");
    const resultsMeta = document.getElementById("resultsMeta");
    const resultsGrid = document.getElementById("resultsGrid");
    const downloadAllLink = document.getElementById("downloadAllLink");

    function escapeHtml(str) {
      return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function fmtTime(sec) {
      const s = Math.max(0, Math.round(sec));
      const m = Math.floor(s / 60);
      const rem = s % 60;
      return m + ":" + String(rem).padStart(2, "0");
    }

    async function loadHealth() {
      try {
        const res = await fetch("/api/health");
        const data = await res.json();
        healthPills.innerHTML = [
          '<span class="pill ' + (data.ffmpeg ? 'ok' : '') + '">FFmpeg: ' + (data.ffmpeg ? 'Ready' : 'Missing') + '</span>',
          '<span class="pill ' + (data.ytDlp ? 'ok' : '') + '">yt-dlp: ' + (data.ytDlp ? 'Ready' : 'Optional') + '</span>',
          '<span class="pill ' + (data.llmConfigured ? 'ok' : '') + '">Hooks: ' + (data.llmConfigured ? 'LLM + Heuristic' : 'Built-in Heuristic') + '</span>'
        ].join("");
      } catch {
        healthPills.innerHTML = '<span class="pill">Engine status unavailable</span>';
      }
    }

    function renderResults(job) {
      resultsSection.style.display = "block";
      resultsTitle.textContent = (job.metadata && job.metadata.title) ? job.metadata.title : "Generated Hooks & Clips";
      resultsMeta.textContent = job.hooks.length + " hooks · " + job.clips.length + " downloadable MP4 clips";

      if (job.downloadAllUrl && job.clips.length > 0) {
        downloadAllLink.href = job.downloadAllUrl;
        downloadAllLink.style.display = "inline-flex";
      } else {
        downloadAllLink.style.display = "none";
      }

      if (job.clips.length > 0) {
        resultsGrid.innerHTML = job.clips.map(function (clip) {
          const sizeMb = (clip.sizeBytes / (1024 * 1024)).toFixed(2);
          return (
            '<div class="clip-card">' +
              '<div class="clip-top">' +
                '<span class="badge">' + escapeHtml(clip.hook.hookStyle.replace(/_/g, " ")) + ' · Score ' + clip.hook.score + '</span>' +
                '<span class="meta-line">' + fmtTime(clip.startSec) + ' - ' + fmtTime(clip.endSec) + ' (' + Math.round(clip.durationSec) + 's)</span>' +
              '</div>' +
              '<h3 class="hook-title">' + escapeHtml(clip.hook.hookText) + '</h3>' +
              '<div class="meta-line">' + escapeHtml(clip.hook.whyItWorks) + '</div>' +
              '<video controls preload="metadata" src="' + escapeHtml(clip.streamUrl) + '"></video>' +
              '<div class="meta-line">File: ' + escapeHtml(clip.outputFileName) + ' (' + sizeMb + ' MB · ' + escapeHtml(clip.aspectRatio) + ')</div>' +
              '<div class="clip-actions">' +
                '<a class="btn btn-primary" href="' + escapeHtml(clip.downloadUrl) + '">Download MP4</a>' +
                '<a class="btn btn-secondary" href="' + escapeHtml(clip.vttUrl) + '">Download VTT</a>' +
                '<button type="button" class="btn btn-secondary copy-btn" data-hook="' + escapeHtml(clip.hook.hookText) + '">Copy Hook</button>' +
              '</div>' +
            '</div>'
          );
        }).join("");
      } else {
        resultsGrid.innerHTML = job.hooks.map(function (hook) {
          return (
            '<div class="clip-card">' +
              '<div class="clip-top">' +
                '<span class="badge">' + escapeHtml(hook.hookStyle.replace(/_/g, " ")) + ' · Score ' + hook.score + '</span>' +
                '<span class="meta-line">' + fmtTime(hook.startSec) + ' - ' + fmtTime(hook.endSec) + '</span>' +
              '</div>' +
              '<h3 class="hook-title">' + escapeHtml(hook.hookText) + '</h3>' +
              '<div class="meta-line">' + escapeHtml(hook.whyItWorks) + '</div>' +
              '<div class="meta-line">' + escapeHtml(hook.transcriptExcerpt) + '</div>' +
              '<div class="clip-actions">' +
                '<button type="button" class="btn btn-secondary copy-btn" data-hook="' + escapeHtml(hook.hookText) + '">Copy Hook</button>' +
              '</div>' +
            '</div>'
          );
        }).join("");
      }

      document.querySelectorAll(".copy-btn").forEach(function (btn) {
        btn.addEventListener("click", async function () {
          const text = btn.getAttribute("data-hook") || "";
          try {
            await navigator.clipboard.writeText(text);
            btn.textContent = "Copied!";
            setTimeout(function () { btn.textContent = "Copy Hook"; }, 1200);
          } catch {}
        });
      });
    }

    async function pollJob(jobId) {
      while (true) {
        const res = await fetch("/api/jobs/" + encodeURIComponent(jobId));
        const job = await res.json();
        statusText.textContent = job.stageMessage || job.status;
        progressBar.style.width = (job.progressPct || 0) + "%";
        feedbackMsg.innerHTML = "";
        if (job.warning) {
          feedbackMsg.innerHTML = '<div class="warning">' + escapeHtml(job.warning) + '</div>';
        }
        if (job.error) {
          feedbackMsg.innerHTML = '<div class="error">' + escapeHtml(job.error) + '</div>';
        }
        if (job.status === "completed") {
          renderResults(job);
          runBtn.disabled = false;
          hooksOnlyBtn.disabled = false;
          return;
        }
        if (job.status === "failed") {
          runBtn.disabled = false;
          hooksOnlyBtn.disabled = false;
          return;
        }
        await new Promise(function (r) { setTimeout(r, 450); });
      }
    }

    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      runBtn.disabled = true;
      hooksOnlyBtn.disabled = true;
      statusBox.classList.add("visible");
      statusText.textContent = "Submitting job...";
      progressBar.style.width = "5%";
      feedbackMsg.innerHTML = "";

      try {
        const fd = new FormData(form);
        const res = await fetch("/api/jobs", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to start job");
        }
        await pollJob(data.id);
      } catch (err) {
        feedbackMsg.innerHTML = '<div class="error">' + escapeHtml(err.message || String(err)) + '</div>';
        runBtn.disabled = false;
        hooksOnlyBtn.disabled = false;
      }
    });

    hooksOnlyBtn.addEventListener("click", async function () {
      runBtn.disabled = true;
      hooksOnlyBtn.disabled = true;
      statusBox.classList.add("visible");
      statusText.textContent = "Generating YouTube hooks...";
      progressBar.style.width = "40%";
      feedbackMsg.innerHTML = "";

      try {
        const payload = {
          youtubeUrl: document.getElementById("youtubeUrl").value || undefined,
          title: document.getElementById("title").value || undefined,
          transcript: document.getElementById("rawTranscript").value || undefined,
          maxClips: Number(document.getElementById("maxClips").value || 5),
          minDurationSec: Number(document.getElementById("minDurationSec").value || 15),
          maxDurationSec: Number(document.getElementById("maxDurationSec").value || 45),
          hookStyle: document.getElementById("hookStyle").value
        };
        const res = await fetch("/api/hooks/generate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Hook generation failed");
        }
        progressBar.style.width = "100%";
        statusText.textContent = "Generated " + data.hooks.length + " hooks (" + data.engineMode + ")";
        renderResults({
          metadata: data.metadata,
          hooks: data.hooks,
          clips: [],
          downloadAllUrl: null
        });
      } catch (err) {
        feedbackMsg.innerHTML = '<div class="error">' + escapeHtml(err.message || String(err)) + '</div>';
      } finally {
        runBtn.disabled = false;
        hooksOnlyBtn.disabled = false;
      }
    });

    loadHealth();
  </script>
</body>
</html>`;
}

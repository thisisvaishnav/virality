import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "../lib/router.js";

interface BeatMarker {
  id: number;
  lane: number;
  y: number;
  speed: number;
  kind: "hook" | "beat";
}

function playCatchChime(): void {
  if (typeof window === "undefined") {
    return;
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) {
    return;
  }
  try {
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.14);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.15);
    setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 200);
  } catch {
    // Ignore browser audio policy errors
  }
}

export interface WaitingGameProps {
  completed: boolean;
  projectId: string;
  onGameInteract: () => void;
  onHidePermanently: () => Promise<void>;
  hiding?: boolean;
}

/**
 * Original Virality "Hook Catcher" client-side waiting game.
 * Shown only for >1m waits, muted by default, permanently hideable,
 * and cleanly interrupted with "Your clips are ready" on job completion.
 */
export function WaitingGame({
  completed,
  projectId,
  onGameInteract,
  onHidePermanently,
  hiding = false
}: WaitingGameProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const catcherLaneRef = useRef<number>(1);
  const markersRef = useRef<BeatMarker[]>([]);
  const nextIdRef = useRef<number>(1);
  const soundEnabledRef = useRef<boolean>(false);

  const [started, setStarted] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [catcherLane, setCatcherLane] = useState(1);
  const [score, setScore] = useState(0);
  const [streak, setStreak] = useState(0);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const moveLane = useCallback(
    (lane: number) => {
      const clamped = Math.max(0, Math.min(2, lane));
      catcherLaneRef.current = clamped;
      setCatcherLane(clamped);
      if (!started) {
        setStarted(true);
      }
      onGameInteract();
    },
    [onGameInteract, started]
  );

  const handleStart = () => {
    setStarted(true);
    onGameInteract();
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (completed || !started) {
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "a" || event.key === "A") {
        event.preventDefault();
        moveLane(catcherLaneRef.current - 1);
      } else if (
        event.key === "ArrowRight" ||
        event.key === "d" ||
        event.key === "D"
      ) {
        event.preventDefault();
        moveLane(catcherLaneRef.current + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [completed, moveLane, started]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }

    const drawFrame = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = "#0b0d0a";
      ctx.fillRect(0, 0, w, h);

      const laneWidth = w / 3;
      ctx.strokeStyle = "#282d24";
      ctx.lineWidth = 1;
      for (let i = 1; i < 3; i++) {
        ctx.beginPath();
        ctx.moveTo(i * laneWidth, 0);
        ctx.lineTo(i * laneWidth, h);
        ctx.stroke();
      }

      // Draw waveform baseline bars (purely procedural original canvas art)
      ctx.fillStyle = "rgba(197, 250, 82, 0.14)";
      for (let i = 0; i < 24; i++) {
        const barH = 6 + ((i * 11) % 16);
        ctx.fillRect(i * (w / 24) + 3, h - barH - 6, w / 24 - 6, barH);
      }

      // Draw falling beat markers
      for (const marker of markersRef.current) {
        const cx = marker.lane * laneWidth + laneWidth / 2;
        ctx.fillStyle = marker.kind === "hook" ? "#c5fa52" : "#f8f8f0";
        ctx.beginPath();
        ctx.roundRect(cx - 18, marker.y - 8, 36, 16, 8);
        ctx.fill();
      }

      // Draw catcher bar
      const catcherX = catcherLaneRef.current * laneWidth + laneWidth / 2;
      ctx.fillStyle = "#c5fa52";
      ctx.beginPath();
      ctx.roundRect(catcherX - 30, h - 28, 60, 12, 6);
      ctx.fill();
    };

    drawFrame();

    if (!started || completed) {
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();
    let spawnAccumulator = 0;

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      spawnAccumulator += dt;

      if (spawnAccumulator >= 0.75) {
        spawnAccumulator = 0;
        const nextId = nextIdRef.current++;
        markersRef.current.push({
          id: nextId,
          lane: (nextId * 7) % 3,
          y: 10,
          speed: 92,
          kind: nextId % 3 === 0 ? "hook" : "beat"
        });
      }

      const h = canvas.height;
      const survivors: BeatMarker[] = [];
      let caughtPoints = 0;
      let missed = false;

      for (const marker of markersRef.current) {
        const nextY = marker.y + marker.speed * dt;
        if (nextY >= h - 34 && nextY <= h - 10 && marker.lane === catcherLaneRef.current) {
          caughtPoints += marker.kind === "hook" ? 25 : 10;
          if (soundEnabledRef.current) {
            playCatchChime();
          }
          continue;
        }
        if (nextY > h + 12) {
          missed = true;
          continue;
        }
        survivors.push({ ...marker, y: nextY });
      }

      markersRef.current = survivors;
      if (caughtPoints > 0) {
        setScore((prev) => prev + caughtPoints);
        setStreak((prev) => prev + 1);
      } else if (missed) {
        setStreak(0);
      }

      drawFrame();
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [completed, started, catcherLane]);

  return (
    <section className="card stack-md waiting-game-card" data-testid="waiting-game-card">
      <div className="row-between">
        <div className="stack-sm" style={{ gap: "2px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>
              Hook Catcher (Optional Wait Mini-Game)
            </h2>
            <span className="badge">Original · Client-only</span>
          </div>
          <span className="muted" style={{ fontSize: "0.8125rem" }}>
            Shown only for longer waits (&gt;1 min). Catch lime hook markers while your video processes.
          </span>
        </div>

        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="waiting-game-sound-toggle"
            aria-pressed={soundEnabled}
            onClick={() => setSoundEnabled((prev) => !prev)}
          >
            Sound: {soundEnabled ? "On" : "Off"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="hide-waiting-game-btn"
            disabled={hiding}
            onClick={() => void onHidePermanently()}
          >
            {hiding ? "Hiding..." : "Hide game permanently"}
          </button>
        </div>
      </div>

      <div className="waiting-game-stage">
        <canvas
          ref={canvasRef}
          width={420}
          height={180}
          className="waiting-game-canvas"
          data-testid="waiting-game-canvas"
        />

        {completed ? (
          <div
            className="ready-interruption-overlay"
            role="status"
            data-testid="waiting-game-ready-interruption"
          >
            <span className="badge badge-lime">Processing complete</span>
            <h3 style={{ margin: 0, fontSize: "1.25rem" }}>Your clips are ready</h3>
            <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              Game paused automatically so you don&apos;t miss your ranked moments.
            </p>
            <Link
              to={`/app/projects/${projectId}`}
              className="btn btn-primary"
              data-testid="waiting-game-view-clips-btn"
            >
              View clips
            </Link>
          </div>
        ) : !started ? (
          <div className="ready-interruption-overlay">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="waiting-game-start"
              onClick={handleStart}
            >
              Start Hook Catcher
            </button>
            <span className="muted" style={{ fontSize: "0.8125rem" }}>
              Use Left / Right arrow keys or lane buttons below.
            </span>
          </div>
        ) : null}
      </div>

      <div className="row-between">
        <div style={{ display: "flex", gap: "8px" }}>
          {[0, 1, 2].map((lane) => (
            <button
              key={lane}
              type="button"
              className={`btn btn-sm${catcherLane === lane ? " btn-primary" : ""}`}
              data-testid={`game-lane-${lane}`}
              disabled={completed}
              onClick={() => moveLane(lane)}
            >
              Lane {lane + 1}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: "12px", fontSize: "0.875rem" }}>
          <span data-testid="waiting-game-score">Score: {score}</span>
          <span className="muted">Streak: {streak}</span>
        </div>
      </div>
    </section>
  );
}

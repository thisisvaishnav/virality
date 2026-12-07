import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from "react";
import { createFlappyAudio, type FlappyAudio } from "../lib/flappy-audio.js";
import { createFlappyLoop, type FlappyLoop } from "../lib/flappy-loop.js";
import {
  FLAPPY_WORLD_HEIGHT,
  FLAPPY_WORLD_WIDTH,
  createFlappySimulation,
  type FlappyPhase,
  type FlappySimulation
} from "../lib/flappy-simulation.js";
import { Link } from "../lib/router.js";

const MAX_DPR = 2;
const WAVEFORM_BAR_COUNT = 32;

function clearCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) {
    return;
  }
  const ctx = canvas.getContext("2d");
  if (ctx && canvas.width > 0 && canvas.height > 0) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  canvas.width = 0;
  canvas.height = 0;
}

function drawPipeSegment(
  ctx: CanvasRenderingContext2D,
  pipeX: number,
  pipeWidth: number,
  shaftY: number,
  shaftH: number,
  capY: number,
  capH: number,
  capOverhang: number
): void {
  if (shaftH > 0) {
    ctx.fillStyle = "#1f3208";
    ctx.fillRect(pipeX, shaftY, pipeWidth, shaftH);
    ctx.fillStyle = "rgba(197, 250, 82, 0.18)";
    ctx.fillRect(pipeX + 4, shaftY, 6, shaftH);
    ctx.strokeStyle = "#467500";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(pipeX + 0.75, shaftY, pipeWidth - 1.5, shaftH);
  }

  ctx.fillStyle = "#2d4a09";
  ctx.beginPath();
  ctx.roundRect(pipeX - capOverhang, capY, pipeWidth + capOverhang * 2, capH, 5);
  ctx.fill();
  ctx.strokeStyle = "#c5fa52";
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawFlappyFrame(
  ctx: CanvasRenderingContext2D,
  sim: FlappySimulation,
  dpr: number,
  reducedMotion: boolean
): void {
  const { worldWidth, worldHeight, groundHeight } = sim.config;
  const groundTopY = worldHeight - groundHeight;
  const scroll = reducedMotion ? 0 : sim.scrollOffset;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Dark Virality sky backdrop
  ctx.fillStyle = "#0b0d0a";
  ctx.fillRect(0, 0, worldWidth, worldHeight);
  ctx.fillStyle = "rgba(197, 250, 82, 0.03)";
  ctx.fillRect(0, groundTopY * 0.5, worldWidth, groundTopY * 0.5);

  // Subtle scrolling grid
  ctx.strokeStyle = "rgba(197, 250, 82, 0.05)";
  ctx.lineWidth = 1;
  const gridSpacing = 40;
  const gridOffset = (scroll * 0.25) % gridSpacing;
  ctx.beginPath();
  for (let x = -gridOffset; x < worldWidth; x += gridSpacing) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, groundTopY);
  }
  for (let y = gridSpacing; y < groundTopY; y += gridSpacing) {
    ctx.moveTo(0, y);
    ctx.lineTo(worldWidth, y);
  }
  ctx.stroke();

  // Procedural audio-waveform skyline along the horizon
  const barStep = worldWidth / WAVEFORM_BAR_COUNT;
  const waveShift = Math.floor((scroll * 0.35) / barStep);
  const waveSubOffset = (scroll * 0.35) % barStep;
  ctx.fillStyle = "rgba(197, 250, 82, 0.11)";
  for (let i = -1; i <= WAVEFORM_BAR_COUNT; i++) {
    const sampleIndex = i + waveShift;
    const barHeight = 8 + ((Math.abs(sampleIndex) * 13 + 5) % 24);
    const barX = i * barStep - waveSubOffset + 3;
    ctx.fillRect(barX, groundTopY - barHeight, barStep - 6, barHeight);
  }

  // Rounded neon-lime pipe obstacles
  const capHeight = 12;
  const capOverhang = 3;
  for (let i = 0; i < sim.pipes.length; i++) {
    const pipe = sim.pipes[i];
    if (!pipe || pipe.x + pipe.width < -10 || pipe.x > worldWidth + 10) {
      continue;
    }

    const halfGap = pipe.gapHeight * 0.5;
    const gapTop = pipe.gapCenterY - halfGap;
    const gapBottom = pipe.gapCenterY + halfGap;

    // Top pipe shaft + lip
    if (gapTop > 0) {
      const topCapY = Math.max(0, gapTop - capHeight);
      const topCapH = Math.min(capHeight, gapTop);
      drawPipeSegment(
        ctx,
        pipe.x,
        pipe.width,
        0,
        Math.max(0, gapTop - capHeight),
        topCapY,
        topCapH,
        capOverhang
      );
    }

    // Bottom pipe shaft + lip
    const bottomH = groundTopY - gapBottom;
    if (bottomH > 0) {
      const botCapH = Math.min(capHeight, bottomH);
      const shaftY = gapBottom + botCapH;
      drawPipeSegment(
        ctx,
        pipe.x,
        pipe.width,
        shaftY,
        Math.max(0, groundTopY - shaftY),
        gapBottom,
        botCapH,
        capOverhang
      );
    }
  }

  // Ground strip
  ctx.fillStyle = "#131611";
  ctx.fillRect(0, groundTopY, worldWidth, groundHeight);

  const stripeSpacing = 24;
  const stripeOffset = scroll % stripeSpacing;
  ctx.strokeStyle = "#282d24";
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let x = -stripeOffset; x < worldWidth + stripeSpacing; x += stripeSpacing) {
    ctx.moveTo(x, groundTopY + 3);
    ctx.lineTo(x - 10, worldHeight);
  }
  ctx.stroke();

  ctx.strokeStyle = "rgba(197, 250, 82, 0.7)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, groundTopY);
  ctx.lineTo(worldWidth, groundTopY);
  ctx.stroke();

  // Virality bird mascot
  ctx.save();
  ctx.translate(sim.birdX, sim.birdY);
  ctx.rotate(sim.birdTilt);

  const r = sim.birdRadius;
  if (sim.phase === "playing") {
    ctx.fillStyle = "rgba(197, 250, 82, 0.14)";
    ctx.beginPath();
    ctx.arc(0, 0, r + 5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Tail accent
  ctx.fillStyle = "#467500";
  ctx.beginPath();
  ctx.moveTo(-r + 1, -3);
  ctx.lineTo(-r - 7, -6);
  ctx.lineTo(-r - 5, 0);
  ctx.lineTo(-r - 7, 5);
  ctx.lineTo(-r + 1, 3);
  ctx.closePath();
  ctx.fill();

  // Bird body
  ctx.fillStyle = "#c5fa52";
  ctx.strokeStyle = "#0b0d0a";
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  ctx.ellipse(0, 0, r + 1.5, r, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Belly highlight
  ctx.fillStyle = "rgba(248, 248, 240, 0.32)";
  ctx.beginPath();
  ctx.ellipse(1, r * 0.35, r * 0.65, r * 0.38, 0, 0, Math.PI * 2);
  ctx.fill();

  // Animated wing
  const wingOffsetY = reducedMotion ? 0 : Math.sin(sim.wingPhase) * 3.2;
  ctx.fillStyle = "#f8f8f0";
  ctx.strokeStyle = "#0b0d0a";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.ellipse(-2.5, 1 + wingOffsetY * 0.5, 6, 3.8, -0.2 + wingOffsetY * 0.08, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Eye
  ctx.fillStyle = "#f8f8f0";
  ctx.beginPath();
  ctx.arc(4.5, -3, 3.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#0b0d0a";
  ctx.beginPath();
  ctx.arc(5.5, -3, 1.6, 0, Math.PI * 2);
  ctx.fill();

  // Beak
  ctx.fillStyle = "#f8f8f0";
  ctx.strokeStyle = "#0b0d0a";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(r - 1, -2);
  ctx.lineTo(r + 7, 0.5);
  ctx.lineTo(r - 1, 3.5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.restore();

  // In-canvas score counter during active flight
  if (sim.phase === "playing") {
    ctx.font = "700 22px Geist, Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillStyle = "rgba(11, 13, 10, 0.75)";
    ctx.fillText(String(sim.score), worldWidth * 0.5 + 1, 13);
    ctx.fillStyle = "#f8f8f0";
    ctx.fillText(String(sim.score), worldWidth * 0.5, 12);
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
 * Virality-styled Flappy Bird client-side waiting game.
 * Shown only for >1m waits, muted by default, permanently hideable per Actor,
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
  const simRef = useRef<FlappySimulation | null>(null);
  const audioRef = useRef<FlappyAudio | null>(null);
  const loopRef = useRef<FlappyLoop | null>(null);
  const completedRef = useRef<boolean>(completed);
  const onGameInteractRef = useRef(onGameInteract);
  const soundEnabledRef = useRef<boolean>(false);
  const lastScoreRef = useRef<number>(0);
  const lastBestRef = useRef<number>(0);
  const lastPhaseRef = useRef<FlappyPhase>("ready");

  const [phase, setPhase] = useState<FlappyPhase>("ready");
  const [score, setScore] = useState(0);
  const [bestScore, setBestScore] = useState(0);
  const [soundEnabled, setSoundEnabled] = useState(false);

  completedRef.current = completed;
  onGameInteractRef.current = onGameInteract;

  const getAudio = useCallback((): FlappyAudio => {
    if (!audioRef.current) {
      audioRef.current = createFlappyAudio();
    }
    return audioRef.current;
  }, []);

  const getSimulation = useCallback((): FlappySimulation => {
    if (!simRef.current) {
      simRef.current = createFlappySimulation({
        callbacks: {
          onFlap: () => audioRef.current?.playFlap(),
          onScore: () => audioRef.current?.playPoint(),
          onCrash: () => audioRef.current?.playCrash()
        }
      });
    }
    return simRef.current;
  }, []);

  const drawCurrent = useCallback(
    (reducedMotionOverride?: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas || completedRef.current) {
        return;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return;
      }
      const sim = getSimulation();
      const dpr =
        typeof window !== "undefined" ? Math.min(MAX_DPR, window.devicePixelRatio || 1) : 1;
      const targetW = Math.round(FLAPPY_WORLD_WIDTH * dpr);
      const targetH = Math.round(FLAPPY_WORLD_HEIGHT * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const reducedMotion =
        reducedMotionOverride ??
        loopRef.current?.isReducedMotion() ??
        (typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      drawFlappyFrame(ctx, sim, dpr, reducedMotion);
    },
    [getSimulation]
  );

  const syncDiscreteState = useCallback((sim: FlappySimulation) => {
    if (sim.score !== lastScoreRef.current) {
      lastScoreRef.current = sim.score;
      setScore(sim.score);
    }
    if (sim.bestScore !== lastBestRef.current) {
      lastBestRef.current = sim.bestScore;
      setBestScore(sim.bestScore);
    }
    if (sim.phase !== lastPhaseRef.current) {
      lastPhaseRef.current = sim.phase;
      setPhase(sim.phase);
    }
  }, []);

  const handleSoundToggle = useCallback(() => {
    if (completedRef.current) {
      return;
    }
    const audio = getAudio();
    const next = !soundEnabledRef.current;
    soundEnabledRef.current = next;
    setSoundEnabled(next);
    audio.setEnabled(next);
  }, [getAudio]);

  const teardownResources = useCallback((resetUiSound: boolean) => {
    loopRef.current?.dispose();
    loopRef.current = null;
    audioRef.current?.close();
    audioRef.current = null;
    soundEnabledRef.current = false;
    if (resetUiSound) {
      setSoundEnabled(false);
    }
    clearCanvas(canvasRef.current);
  }, []);

  const handleHideClick = useCallback(() => {
    teardownResources(true);
    void onHidePermanently();
  }, [onHidePermanently, teardownResources]);

  const handleFlap = useCallback(() => {
    if (completedRef.current || loopRef.current?.isHidden()) {
      return;
    }
    const sim = getSimulation();
    if (sim.phase === "game-over") {
      return;
    }
    onGameInteractRef.current();
    if (sim.flap()) {
      syncDiscreteState(sim);
      drawCurrent();
      loopRef.current?.start();
    }
  }, [drawCurrent, getSimulation, syncDiscreteState]);

  const handlePlayAgain = useCallback(() => {
    if (completedRef.current) {
      return;
    }
    loopRef.current?.stop();
    const sim = getSimulation();
    sim.reset();
    syncDiscreteState(sim);
    drawCurrent();
    canvasRef.current?.focus({ preventScroll: true });
  }, [drawCurrent, getSimulation, syncDiscreteState]);

  // Animation loop, visibility pause/resume, reduced-motion listener, and full teardown
  useEffect(() => {
    if (completed) {
      teardownResources(true);
      return;
    }

    const loop = createFlappyLoop({
      canResume: () => !completedRef.current && getSimulation().phase === "playing",
      onFrame: (dt, reducedMotion) => {
        const sim = getSimulation();
        if (completedRef.current || sim.phase !== "playing") {
          drawCurrent(reducedMotion);
          return false;
        }
        sim.step(dt);
        syncDiscreteState(sim);
        drawCurrent(reducedMotion);
        return sim.phase === "playing" && !completedRef.current;
      },
      onReducedMotionChange: (reducedMotion) => {
        drawCurrent(reducedMotion);
      }
    });

    loopRef.current = loop;
    drawCurrent(loop.isReducedMotion());
    if (getSimulation().phase === "playing") {
      loop.start();
    }

    return () => {
      loop.dispose();
      if (loopRef.current === loop) {
        loopRef.current = null;
      }
      teardownResources(false);
    };
  }, [completed, drawCurrent, getSimulation, syncDiscreteState, teardownResources]);

  // Global keyboard controls: Space / ArrowUp without page scrolling
  useEffect(() => {
    if (completed) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (loopRef.current?.isHidden()) {
        return;
      }
      const isSpace = event.code === "Space" || event.key === " ";
      const isArrowUp = event.code === "ArrowUp" || event.key === "ArrowUp";
      if (!isSpace && !isArrowUp) {
        return;
      }

      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName;
      if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
        return;
      }

      if (isSpace) {
        const testId = target?.getAttribute?.("data-testid") ?? "";
        if (
          (tagName === "BUTTON" || tagName === "A") &&
          testId !== "waiting-game-start" &&
          testId !== "waiting-game-flap-btn"
        ) {
          return;
        }
      }

      const sim = getSimulation();
      if (sim.phase === "game-over") {
        return;
      }

      event.preventDefault();
      if (!event.repeat) {
        handleFlap();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [completed, getSimulation, handleFlap]);

  const handleCanvasKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    if (event.code === "Space" || event.key === " " || event.code === "ArrowUp" || event.key === "ArrowUp") {
      event.preventDefault();
    }
  };

  return (
    <section className="card stack-md waiting-game-card" data-testid="waiting-game-card">
      <div className="row-between">
        <div className="stack-sm" style={{ gap: "2px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>
              Flappy Virality (Optional Wait Mini-Game)
            </h2>
            <span className="badge">Original · Client-only</span>
          </div>
          <span className="muted" style={{ fontSize: "0.8125rem" }}>
            Shown only for longer waits (&gt;1 min). Flap through lime pipes while your video processes.
          </span>
        </div>

        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="waiting-game-sound-toggle"
            aria-pressed={soundEnabled}
            disabled={completed}
            onClick={handleSoundToggle}
          >
            Sound: {soundEnabled ? "On" : "Off"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="hide-waiting-game-btn"
            disabled={hiding}
            onClick={handleHideClick}
          >
            {hiding ? "Hiding..." : "Hide game permanently"}
          </button>
        </div>
      </div>

      <div className="waiting-game-stage">
        <canvas
          ref={canvasRef}
          tabIndex={0}
          aria-label="Flappy Virality waiting game stage"
          className="waiting-game-canvas"
          data-testid="waiting-game-canvas"
          onKeyDown={handleCanvasKeyDown}
          onPointerDown={(event) => {
            event.preventDefault();
            canvasRef.current?.focus({ preventScroll: true });
            handleFlap();
          }}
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
        ) : phase === "ready" ? (
          <div
            className="ready-interruption-overlay"
            data-testid="waiting-game-ready-overlay"
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) {
                event.preventDefault();
                canvasRef.current?.focus({ preventScroll: true });
                handleFlap();
              }
            }}
          >
            <span className="badge badge-lime">Ready to fly</span>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="waiting-game-start"
              onClick={() => {
                canvasRef.current?.focus({ preventScroll: true });
                handleFlap();
              }}
            >
              Start Flappy Bird
            </button>
            <span className="muted" style={{ fontSize: "0.8125rem" }}>
              Press Space, Up Arrow, or tap to flap before gravity begins.
            </span>
          </div>
        ) : phase === "game-over" ? (
          <div
            className="ready-interruption-overlay"
            role="status"
            data-testid="waiting-game-gameover-overlay"
          >
            <span className="badge">Game Over</span>
            <div style={{ display: "flex", gap: "16px", fontSize: "0.9375rem", fontWeight: 600 }}>
              <span data-testid="waiting-game-gameover-score">Score: {score}</span>
              <span className="muted" data-testid="waiting-game-gameover-best">
                Best: {bestScore}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="waiting-game-play-again"
              onClick={handlePlayAgain}
            >
              Play Again
            </button>
          </div>
        ) : null}
      </div>

      <div className="row-between">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="waiting-game-flap-btn"
          disabled={completed || phase === "game-over"}
          onClick={() => {
            canvasRef.current?.focus({ preventScroll: true });
            handleFlap();
          }}
        >
          Flap (Space / ↑)
        </button>

        <div style={{ display: "flex", gap: "12px", fontSize: "0.875rem", alignItems: "center" }}>
          <span data-testid="waiting-game-score">Score: {score}</span>
          <span className="muted" data-testid="waiting-game-best">
            Best: {bestScore}
          </span>
        </div>
      </div>
    </section>
  );
}

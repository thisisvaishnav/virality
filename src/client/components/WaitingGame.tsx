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
  FLAPPY_MAX_DPR,
  clearFlappyCanvas,
  drawFlappyFrame
} from "../lib/flappy-renderer.js";
import {
  FLAPPY_WORLD_HEIGHT,
  FLAPPY_WORLD_WIDTH,
  createFlappySimulation,
  type FlappyPhase,
  type FlappySimulation
} from "../lib/flappy-simulation.js";
import {
  HardwareChassis,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "./ui/index.js";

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
  const keydownCleanupRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef<boolean>(true);
  const hideInFlightRef = useRef<boolean>(false);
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
        typeof window !== "undefined" ? Math.min(FLAPPY_MAX_DPR, window.devicePixelRatio || 1) : 1;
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

  const removeKeydownListener = useCallback(() => {
    keydownCleanupRef.current?.();
    keydownCleanupRef.current = null;
  }, []);

  const teardownResources = useCallback(
    (resetUiSound: boolean) => {
      removeKeydownListener();
      loopRef.current?.dispose();
      loopRef.current = null;
      audioRef.current?.dispose();
      audioRef.current = null;
      soundEnabledRef.current = false;
      if (resetUiSound) {
        setSoundEnabled(false);
      }
      clearFlappyCanvas(canvasRef.current);
    },
    [removeKeydownListener]
  );

  const handleHideClick = useCallback(async () => {
    if (hideInFlightRef.current || completedRef.current) {
      return;
    }
    hideInFlightRef.current = true;
    try {
      await onHidePermanently();
      if (mountedRef.current) {
        teardownResources(true);
      }
    } catch {
      // Keep the waiting game functional and recoverable if hiding fails
    } finally {
      hideInFlightRef.current = false;
    }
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

  const focusAndFlap = useCallback(() => {
    canvasRef.current?.focus({ preventScroll: true });
    handleFlap();
  }, [handleFlap]);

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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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

    removeKeydownListener();
    window.addEventListener("keydown", onKeyDown);
    keydownCleanupRef.current = () => {
      window.removeEventListener("keydown", onKeyDown);
    };
    return removeKeydownListener;
  }, [completed, getSimulation, handleFlap, removeKeydownListener]);

  const handleCanvasKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    if (event.code === "Space" || event.key === " " || event.code === "ArrowUp" || event.key === "ArrowUp") {
      event.preventDefault();
    }
  };

  return (
    <HardwareChassis
      as="section"
      showScrews
      screwSize="sm"
      className="sv-card-pad sv-stack-md"
      data-testid="waiting-game-card"
    >
      <div className="sv-row-between sv-row-wrap sv-gap-md">
        <div className="sv-stack-xs sv-min-0">
          <div className="sv-cluster sv-gap-sm">
            <Typography as="h2" variant="title-md" tone="default">
              Flappy Virality (Optional Wait Mini-Game)
            </Typography>
            <SkeuoBadge variant="neutral" size="sm">
              Original · Client-only
            </SkeuoBadge>
          </div>
          <Typography as="p" variant="body-md" tone="muted" className="sv-text-sm">
            Shown only for longer waits (&gt;1 min). Flap through lime pipes while your video
            processes.
          </Typography>
        </div>

        <div className="sv-cluster sv-gap-sm">
          <SkeuoButton
            variant={soundEnabled ? "tab-active" : "tab"}
            size="sm"
            data-testid="waiting-game-sound-toggle"
            aria-pressed={soundEnabled}
            disabled={completed}
            onClick={handleSoundToggle}
          >
            Sound: {soundEnabled ? "On" : "Off"}
          </SkeuoButton>
          <SkeuoButton
            variant="tab"
            size="sm"
            data-testid="hide-waiting-game-btn"
            disabled={hiding}
            onClick={() => void handleHideClick()}
          >
            {hiding ? "Hiding..." : "Hide game permanently"}
          </SkeuoButton>
        </div>
      </div>

      <RecessedWell className="sv-waiting-game-stage">
        <canvas
          ref={canvasRef}
          tabIndex={0}
          aria-label="Flappy Virality waiting game stage"
          className="sv-waiting-game-canvas"
          data-testid="waiting-game-canvas"
          onKeyDown={handleCanvasKeyDown}
          onPointerDown={(event) => {
            event.preventDefault();
            focusAndFlap();
          }}
        />

        {completed ? (
          <div
            className="sv-waiting-game-overlay"
            role="status"
            data-testid="waiting-game-ready-interruption"
          >
            <SkeuoBadge variant="lime" size="sm">
              <StatusLed size={7} tone="lime" />
              <span>Processing complete</span>
            </SkeuoBadge>
            <Typography as="h3" variant="title-lg" tone="default">
              Your clips are ready
            </Typography>
            <Typography as="p" variant="body-md" tone="muted" className="sv-text-sm-relaxed">
              Game paused automatically so you don&apos;t miss your ranked moments.
            </Typography>
            <SkeuoButton
              to={`/app/projects/${projectId}`}
              variant="lime"
              size="md"
              data-testid="waiting-game-view-clips-btn"
            >
              View clips
            </SkeuoButton>
          </div>
        ) : phase === "ready" ? (
          <div
            className="sv-waiting-game-overlay"
            data-testid="waiting-game-ready-overlay"
            onPointerDown={(event) => {
              if ((event.target as HTMLElement | null)?.closest("button")) {
                return;
              }
              event.preventDefault();
              focusAndFlap();
            }}
          >
            <SkeuoBadge variant="lime" size="sm">
              <StatusLed size={7} tone="lime" />
              <span>Ready to fly</span>
            </SkeuoBadge>
            <SkeuoButton
              variant="lime"
              size="md"
              data-testid="waiting-game-start"
              onClick={focusAndFlap}
            >
              Start Flappy Bird
            </SkeuoButton>
            <Typography variant="label-sm" tone="muted">
              Press Space, Up Arrow, or tap to flap before gravity begins.
            </Typography>
          </div>
        ) : phase === "game-over" ? (
          <div
            className="sv-waiting-game-overlay"
            role="status"
            data-testid="waiting-game-gameover-overlay"
          >
            <SkeuoBadge variant="neutral" size="sm">
              Game Over
            </SkeuoBadge>
            <div className="sv-cluster sv-gap-md">
              <Typography variant="label-md" tone="default" tabularNums>
                <span data-testid="waiting-game-gameover-score">Score: {score}</span>
              </Typography>
              <Typography variant="label-md" tone="muted" tabularNums>
                <span data-testid="waiting-game-gameover-best">Best: {bestScore}</span>
              </Typography>
            </div>
            <SkeuoButton
              variant="lime"
              size="md"
              data-testid="waiting-game-play-again"
              onClick={handlePlayAgain}
            >
              Play Again
            </SkeuoButton>
          </div>
        ) : null}
      </RecessedWell>

      <div className="sv-row-between sv-row-wrap sv-gap-md">
        <SkeuoButton
          variant="lime"
          size="sm"
          data-testid="waiting-game-flap-btn"
          disabled={completed || phase === "game-over"}
          onClick={focusAndFlap}
        >
          Flap (Space / ↑)
        </SkeuoButton>

        <div className="sv-cluster sv-gap-md">
          <Typography variant="label-md" tone="default" tabularNums>
            <span data-testid="waiting-game-score">Score: {score}</span>
          </Typography>
          <Typography variant="label-md" tone="muted" tabularNums>
            <span data-testid="waiting-game-best">Best: {bestScore}</span>
          </Typography>
        </div>
      </div>
    </HardwareChassis>
  );
}

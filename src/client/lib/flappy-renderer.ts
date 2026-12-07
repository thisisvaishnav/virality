import type { FlappySimulation } from "./flappy-simulation.js";

export const FLAPPY_MAX_DPR = 2;

const WAVEFORM_BAR_COUNT = 32;
const GRID_SPACING = 40;
const PIPE_CAP_HEIGHT = 12;
const PIPE_CAP_OVERHANG = 3;
const PIPE_CAP_RADIUS = 5;
const GROUND_STRIPE_SPACING = 24;

const PALETTE = {
  skyBackdrop: "#0b0d0a",
  skyTint: "rgba(197, 250, 82, 0.03)",
  gridStroke: "rgba(197, 250, 82, 0.05)",
  waveformFill: "rgba(197, 250, 82, 0.11)",
  pipeShaftFill: "#1f3208",
  pipeShaftHighlight: "rgba(197, 250, 82, 0.18)",
  pipeShaftStroke: "#467500",
  pipeCapFill: "#2d4a09",
  pipeCapStroke: "#c5fa52",
  groundFill: "#131611",
  groundStripeStroke: "#282d24",
  groundTopLine: "rgba(197, 250, 82, 0.7)",
  birdAura: "rgba(197, 250, 82, 0.14)",
  birdTail: "#467500",
  birdBody: "#c5fa52",
  birdOutline: "#0b0d0a",
  birdBelly: "rgba(248, 248, 240, 0.32)",
  birdAccent: "#f8f8f0",
  scoreShadow: "rgba(11, 13, 10, 0.75)",
  scoreFill: "#f8f8f0"
} as const;

/**
 * Clears any rendered 2D context pixels and resets the canvas backing store dimensions to zero.
 */
export function clearFlappyCanvas(canvas: HTMLCanvasElement | null): void {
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

/**
 * Draws one pipe shaft (when positive height) and its rounded neon-lime cap lip.
 */
export function drawPipeSegment(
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
    ctx.fillStyle = PALETTE.pipeShaftFill;
    ctx.fillRect(pipeX, shaftY, pipeWidth, shaftH);
    ctx.fillStyle = PALETTE.pipeShaftHighlight;
    ctx.fillRect(pipeX + 4, shaftY, 6, shaftH);
    ctx.strokeStyle = PALETTE.pipeShaftStroke;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(pipeX + 0.75, shaftY, pipeWidth - 1.5, shaftH);
  }

  ctx.fillStyle = PALETTE.pipeCapFill;
  ctx.beginPath();
  ctx.roundRect(pipeX - capOverhang, capY, pipeWidth + capOverhang * 2, capH, PIPE_CAP_RADIUS);
  ctx.fill();
  ctx.strokeStyle = PALETTE.pipeCapStroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/**
 * Renders one complete procedural 2D frame of Flappy Virality onto a scaled canvas context.
 */
export function drawFlappyFrame(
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
  ctx.fillStyle = PALETTE.skyBackdrop;
  ctx.fillRect(0, 0, worldWidth, worldHeight);
  ctx.fillStyle = PALETTE.skyTint;
  ctx.fillRect(0, groundTopY * 0.5, worldWidth, groundTopY * 0.5);

  // Subtle scrolling grid
  ctx.strokeStyle = PALETTE.gridStroke;
  ctx.lineWidth = 1;
  const gridOffset = (scroll * 0.25) % GRID_SPACING;
  ctx.beginPath();
  for (let x = -gridOffset; x < worldWidth; x += GRID_SPACING) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, groundTopY);
  }
  for (let y = GRID_SPACING; y < groundTopY; y += GRID_SPACING) {
    ctx.moveTo(0, y);
    ctx.lineTo(worldWidth, y);
  }
  ctx.stroke();

  // Procedural audio-waveform skyline along the horizon
  const barStep = worldWidth / WAVEFORM_BAR_COUNT;
  const waveShift = Math.floor((scroll * 0.35) / barStep);
  const waveSubOffset = (scroll * 0.35) % barStep;
  ctx.fillStyle = PALETTE.waveformFill;
  for (let i = -1; i <= WAVEFORM_BAR_COUNT; i++) {
    const sampleIndex = i + waveShift;
    const barHeight = 8 + ((Math.abs(sampleIndex) * 13 + 5) % 24);
    const barX = i * barStep - waveSubOffset + 3;
    ctx.fillRect(barX, groundTopY - barHeight, barStep - 6, barHeight);
  }

  // Rounded neon-lime pipe obstacles
  for (let i = 0; i < sim.pipes.length; i++) {
    const pipe = sim.pipes[i];
    if (!pipe || pipe.x + pipe.width < -10 || pipe.x > worldWidth + 10) {
      continue;
    }

    const halfGap = pipe.gapHeight * 0.5;
    const gapTop = pipe.gapCenterY - halfGap;
    const gapBottom = pipe.gapCenterY + halfGap;

    if (gapTop > 0) {
      const topCapY = Math.max(0, gapTop - PIPE_CAP_HEIGHT);
      const topCapH = Math.min(PIPE_CAP_HEIGHT, gapTop);
      drawPipeSegment(
        ctx,
        pipe.x,
        pipe.width,
        0,
        Math.max(0, gapTop - PIPE_CAP_HEIGHT),
        topCapY,
        topCapH,
        PIPE_CAP_OVERHANG
      );
    }

    const bottomH = groundTopY - gapBottom;
    if (bottomH > 0) {
      const botCapH = Math.min(PIPE_CAP_HEIGHT, bottomH);
      const shaftY = gapBottom + botCapH;
      drawPipeSegment(
        ctx,
        pipe.x,
        pipe.width,
        shaftY,
        Math.max(0, groundTopY - shaftY),
        gapBottom,
        botCapH,
        PIPE_CAP_OVERHANG
      );
    }
  }

  // Ground strip
  ctx.fillStyle = PALETTE.groundFill;
  ctx.fillRect(0, groundTopY, worldWidth, groundHeight);

  const stripeOffset = scroll % GROUND_STRIPE_SPACING;
  ctx.strokeStyle = PALETTE.groundStripeStroke;
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let x = -stripeOffset; x < worldWidth + GROUND_STRIPE_SPACING; x += GROUND_STRIPE_SPACING) {
    ctx.moveTo(x, groundTopY + 3);
    ctx.lineTo(x - 10, worldHeight);
  }
  ctx.stroke();

  ctx.strokeStyle = PALETTE.groundTopLine;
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
    ctx.fillStyle = PALETTE.birdAura;
    ctx.beginPath();
    ctx.arc(0, 0, r + 5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Tail accent
  ctx.fillStyle = PALETTE.birdTail;
  ctx.beginPath();
  ctx.moveTo(-r + 1, -3);
  ctx.lineTo(-r - 7, -6);
  ctx.lineTo(-r - 5, 0);
  ctx.lineTo(-r - 7, 5);
  ctx.lineTo(-r + 1, 3);
  ctx.closePath();
  ctx.fill();

  // Bird body
  ctx.fillStyle = PALETTE.birdBody;
  ctx.strokeStyle = PALETTE.birdOutline;
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  ctx.ellipse(0, 0, r + 1.5, r, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Belly highlight
  ctx.fillStyle = PALETTE.birdBelly;
  ctx.beginPath();
  ctx.ellipse(1, r * 0.35, r * 0.65, r * 0.38, 0, 0, Math.PI * 2);
  ctx.fill();

  // Animated wing
  const wingOffsetY = reducedMotion ? 0 : Math.sin(sim.wingPhase) * 3.2;
  ctx.fillStyle = PALETTE.birdAccent;
  ctx.strokeStyle = PALETTE.birdOutline;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.ellipse(-2.5, 1 + wingOffsetY * 0.5, 6, 3.8, -0.2 + wingOffsetY * 0.08, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Eye
  ctx.fillStyle = PALETTE.birdAccent;
  ctx.beginPath();
  ctx.arc(4.5, -3, 3.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = PALETTE.birdOutline;
  ctx.beginPath();
  ctx.arc(5.5, -3, 1.6, 0, Math.PI * 2);
  ctx.fill();

  // Beak
  ctx.fillStyle = PALETTE.birdAccent;
  ctx.strokeStyle = PALETTE.birdOutline;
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
    ctx.fillStyle = PALETTE.scoreShadow;
    ctx.fillText(String(sim.score), worldWidth * 0.5 + 1, 13);
    ctx.fillStyle = PALETTE.scoreFill;
    ctx.fillText(String(sim.score), worldWidth * 0.5, 12);
  }
}

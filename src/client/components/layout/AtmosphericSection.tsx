import type { ReactNode } from "react";
import {
  DitheredCanvas,
  type DitherGradientFn,
  type DitherRevealTrigger
} from "../ui/DitheredCanvas.js";

export interface AtmosphericSectionProps {
  canvasId?: string;
  pixelSize?: number;
  gap?: number;
  canvasOpacity?: number;
  gradient: DitherGradientFn;
  revealTrigger?: DitherRevealTrigger;
  revealDurationMs?: number;
  children: ReactNode;
}

export function AtmosphericSection({
  canvasId,
  pixelSize = 6,
  gap = 1,
  canvasOpacity = 0.9,
  gradient,
  revealTrigger,
  revealDurationMs,
  children
}: AtmosphericSectionProps) {
  return (
    <div className="sv-atmospheric">
      <DitheredCanvas
        id={canvasId}
        pixelSize={pixelSize}
        gap={gap}
        gradient={gradient}
        revealTrigger={revealTrigger}
        revealDurationMs={revealDurationMs}
        className="sv-atmospheric-canvas"
        style={{ opacity: canvasOpacity }}
      />
      {children}
    </div>
  );
}

import type { CSSProperties, HTMLAttributes, ReactNode } from "react";

import { Card, useStudioPrimitives } from "../shadcn/primitives.js";

export type StatusLedTone = "lime" | "success" | "warning" | "danger" | "info" | "muted";

export interface HardwareChassisProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  as?: "div" | "article" | "section";
  id?: string;
  screwSize?: "sm" | "md";
  showScrews?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function HardwareChassis({
  as = "div",
  id,
  screwSize = "sm",
  showScrews = false,
  className,
  style,
  children,
  ...rest
}: HardwareChassisProps) {
  const isStudio = useStudioPrimitives();
  const Component = isStudio ? Card : as;
  const screwDim = screwSize === "md" ? 10 : 8;
  const screwOffset = screwSize === "md" ? 14 : 10;

  return (
    <Component
      as={isStudio ? as : undefined}
      id={id}
      className={["skeuo-chassis", className ?? ""].filter(Boolean).join(" ")}
      style={style}
      {...rest}
    >
      {showScrews ? (
        <>
          <span
            aria-hidden="true"
            className="skeuo-screw"
            style={{ width: screwDim, height: screwDim, top: screwOffset, left: screwOffset }}
          />
          <span
            aria-hidden="true"
            className="skeuo-screw"
            style={{ width: screwDim, height: screwDim, top: screwOffset, right: screwOffset }}
          />
          <span
            aria-hidden="true"
            className="skeuo-screw"
            style={{ width: screwDim, height: screwDim, bottom: screwOffset, left: screwOffset }}
          />
          <span
            aria-hidden="true"
            className="skeuo-screw"
            style={{ width: screwDim, height: screwDim, bottom: screwOffset, right: screwOffset }}
          />
        </>
      ) : null}
      {children}
    </Component>
  );
}

export function RecessedWell({
  className,
  style,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement> & {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      className={["skeuo-well", className ?? ""].filter(Boolean).join(" ")}
      style={style}
      {...rest}
    >
      {children}
    </div>
  );
}

export function GlassSheen() {
  return <div className="skeuo-glass-sheen" aria-hidden="true" />;
}

export function StatusLed({
  size = 10,
  tone = "lime",
  pulse = false,
  className
}: {
  size?: number;
  tone?: StatusLedTone;
  pulse?: boolean;
  className?: string;
}) {
  const toneClass = tone === "lime" ? "" : `skeuo-led-${tone}`;
  const pulseClass = pulse ? "skeuo-led-pulse" : "";

  return (
    <span
      className={["skeuo-led", toneClass, pulseClass, className ?? ""].filter(Boolean).join(" ")}
      aria-hidden="true"
      style={{ width: size, height: size }}
    />
  );
}

export function ProcessingHub({
  id,
  className,
  style,
  children
}: {
  id?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      className={["skeuo-hub", className ?? ""].filter(Boolean).join(" ")}
      style={style}
    >
      {children}
    </div>
  );
}

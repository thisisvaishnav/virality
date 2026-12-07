import type { CSSProperties, ReactNode } from "react";

export interface HardwareChassisProps {
  as?: "div" | "article";
  id?: string;
  screwSize?: "sm" | "md";
  showScrews?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export function HardwareChassis({
  as: Component = "div",
  id,
  screwSize = "sm",
  showScrews = false,
  className,
  style,
  children
}: HardwareChassisProps) {
  const screwDim = screwSize === "md" ? 10 : 8;
  const screwOffset = screwSize === "md" ? 14 : 10;

  return (
    <Component
      id={id}
      className={["skeuo-chassis", className ?? ""].filter(Boolean).join(" ")}
      style={style}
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
  children
}: {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      className={["skeuo-well", className ?? ""].filter(Boolean).join(" ")}
      style={style}
    >
      {children}
    </div>
  );
}

export function GlassSheen() {
  return <div className="skeuo-glass-sheen" aria-hidden="true" />;
}

export function StatusLed({ size = 10 }: { size?: number }) {
  return (
    <span
      className="skeuo-led"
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

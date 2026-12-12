import type { ComponentProps } from "react";

function classes(base: string, extra?: string) {
  return extra ? base + " " + extra : base;
}

// Source-owned shadcn primitives, adapted to Virality's CSS tokens rather than
// adding Tailwind to a dashboard that already has a scoped stylesheet.
export function Card({ className, ...props }: ComponentProps<"section">) {
  return <section data-slot="card" className={classes("sv-dashboard-card", className)} {...props} />;
}

export function Badge({ className, ...props }: ComponentProps<"span">) {
  return <span data-slot="badge" className={classes("sv-dashboard-badge", className)} {...props} />;
}

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input data-slot="input" className={classes("sv-dashboard-input", className)} {...props} />;
}

export function Button({ className, type = "button", ...props }: ComponentProps<"button">) {
  return <button data-slot="button" type={type} className={classes("sv-dashboard-button", className)} {...props} />;
}

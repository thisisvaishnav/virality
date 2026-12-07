import { PLANS } from "../../shared/plans.js";
import type { PlanTier } from "../../shared/types.js";

export { formatDuration, formatPriceFromCents } from "../../shared/marketing.js";

/**
 * Formats an ISO timestamp as a UTC date string (e.g. "Nov 15, 2026").
 */
export function formatUtcDate(isoDate: string | null): string {
  if (!isoDate) {
    return "—";
  }
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  });
}

/**
 * Formats an ISO timestamp as a UTC date + time string (e.g. "Nov 15, 02:30 PM UTC").
 */
export function formatUtcDateTime(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short"
  });
}

/**
 * Returns the canonical display label for a subscription PlanTier.
 */
export function formatPlanName(plan: PlanTier): string {
  return PLANS[plan].name;
}

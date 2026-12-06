export const PAID_SOURCE_RETENTION_DAYS = 30;
export const PAID_CLIP_RETENTION_DAYS = 90;
export const MS_PER_HOUR = 3_600_000;
export const MS_PER_DAY = 86_400_000;

export interface RetentionMetrics {
  isExpired: boolean;
  remainingDays: number | null;
  remainingHours: number | null;
}

export function addDaysIso(base: Date, days: number): string {
  return new Date(base.getTime() + days * MS_PER_DAY).toISOString();
}

export function computeRetentionMetrics(
  retentionExpiresAt: string | null | undefined,
  nowMs: number,
  statusIsExpired = false
): RetentionMetrics {
  if (!retentionExpiresAt) {
    return {
      isExpired: statusIsExpired,
      remainingDays: statusIsExpired ? 0 : null,
      remainingHours: statusIsExpired ? 0 : null
    };
  }
  const expiresMs = Date.parse(retentionExpiresAt);
  if (Number.isNaN(expiresMs)) {
    return {
      isExpired: statusIsExpired,
      remainingDays: statusIsExpired ? 0 : null,
      remainingHours: statusIsExpired ? 0 : null
    };
  }
  const diffMs = expiresMs - nowMs;
  if (diffMs <= 0 || statusIsExpired) {
    return {
      isExpired: true,
      remainingDays: 0,
      remainingHours: 0
    };
  }
  return {
    isExpired: false,
    remainingDays: Math.ceil(diffMs / MS_PER_DAY),
    remainingHours: Math.ceil(diffMs / MS_PER_HOUR)
  };
}

export function formatRetentionRemaining(input: {
  isExpired: boolean;
  remainingDays: number | null;
  remainingHours: number | null;
  isTrial?: boolean;
}): string | null {
  if (input.isExpired) {
    return "Expired";
  }
  if (input.remainingHours === null && input.remainingDays === null) {
    return null;
  }
  if (input.isTrial && input.remainingHours !== null) {
    return `${input.remainingHours}h left`;
  }
  if (input.remainingHours !== null && input.remainingHours < 24) {
    return `${input.remainingHours}h left`;
  }
  if (input.remainingDays !== null) {
    return `${input.remainingDays}d left`;
  }
  return input.remainingHours !== null ? `${input.remainingHours}h left` : null;
}

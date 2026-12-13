import { PAID_CLIP_RETENTION_DAYS, PAID_SOURCE_RETENTION_DAYS } from "./retention.js";
import type { PlanTier } from "./types.js";

export interface PlanDefinition {
  tier: PlanTier;
  name: string;
  badge: string | null;
  tagline: string;
  monthlyPriceCents: number;
  annualMonthlyEquivalentCents: number;
  monthlyMinutes: number;
  maxWorkspaces: number;
  includedSeats: number;
  extraSeatMonthlyCents: number | null;
  maxClipsPerRun: number;
  maxResolution: "720p" | "1080p";
  watermarkRequired: boolean;
  directPublishingEnabled: boolean;
  trialMaxSourceMinutes: number | null;
  trialRetentionHours: number | null;
  paidSourceRetentionDays: number | null;
  paidClipRetentionDays: number | null;
}

export const FREE_TRIAL_LIMITS = {
  maxSourceMinutes: 10,
  maxClipsPerRun: 3,
  retentionHours: 24
} as const;

export const PLANS: Record<PlanTier, PlanDefinition> = {
  free_trial: {
    tier: "free_trial",
    name: "Free Trial",
    badge: null,
    tagline: "One free attempt to test clip discovery and export",
    monthlyPriceCents: 0,
    annualMonthlyEquivalentCents: 0,
    monthlyMinutes: 10,
    maxWorkspaces: 1,
    includedSeats: 1,
    extraSeatMonthlyCents: null,
    maxClipsPerRun: FREE_TRIAL_LIMITS.maxClipsPerRun,
    maxResolution: "720p",
    watermarkRequired: true,
    directPublishingEnabled: false,
    trialMaxSourceMinutes: FREE_TRIAL_LIMITS.maxSourceMinutes,
    trialRetentionHours: FREE_TRIAL_LIMITS.retentionHours,
    paidSourceRetentionDays: null,
    paidClipRetentionDays: null
  },
  pro: {
    tier: "pro",
    name: "Pro",
    badge: "Best for Clippers",
    tagline: "For solo clippers managing client channels",
    monthlyPriceCents: 3900,
    annualMonthlyEquivalentCents: 3120,
    monthlyMinutes: 300,
    maxWorkspaces: 3,
    includedSeats: 1,
    extraSeatMonthlyCents: null,
    maxClipsPerRun: 20,
    maxResolution: "1080p",
    watermarkRequired: false,
    directPublishingEnabled: true,
    trialMaxSourceMinutes: null,
    trialRetentionHours: null,
    paidSourceRetentionDays: PAID_SOURCE_RETENTION_DAYS,
    paidClipRetentionDays: PAID_CLIP_RETENTION_DAYS
  },
  agency: {
    tier: "agency",
    name: "Agency",
    badge: null,
    tagline: "For clipping teams managing multiple creators",
    monthlyPriceCents: 14900,
    annualMonthlyEquivalentCents: 11920,
    monthlyMinutes: 3000,
    maxWorkspaces: 10,
    includedSeats: 3,
    extraSeatMonthlyCents: 2900,
    maxClipsPerRun: 20,
    maxResolution: "1080p",
    watermarkRequired: false,
    directPublishingEnabled: true,
    trialMaxSourceMinutes: null,
    trialRetentionHours: null,
    paidSourceRetentionDays: PAID_SOURCE_RETENTION_DAYS,
    paidClipRetentionDays: PAID_CLIP_RETENTION_DAYS
  }
};

export interface TopupPackDefinition {
  code: string;
  label: string;
  minutes: number;
  priceCents: number;
  validMonths: number;
}

export const TOPUP_PACKS: readonly TopupPackDefinition[] = [
  {
    code: "topup_60",
    label: "60 minutes",
    minutes: 60,
    priceCents: 1200,
    validMonths: 12
  },
  {
    code: "topup_250",
    label: "250 minutes",
    minutes: 250,
    priceCents: 4500,
    validMonths: 12
  },
  {
    code: "topup_600",
    label: "600 minutes",
    minutes: 600,
    priceCents: 9600,
    validMonths: 12
  }
] as const;

export function getTopupPackByCode(code: string): TopupPackDefinition | null {
  return TOPUP_PACKS.find((pack) => pack.code === code) ?? null;
}

export const DEFAULT_WORKSPACE_CONFIG = {
  name: "Default Workspace",
  creatorName: "",
  captionStyle: "clean_minimal",
  fontFamily: "Geist",
  primaryColor: "#f8f8f0",
  accentColor: "#c5fa52",
  logoUrl: null,
  watermarkEnabled: true,
  defaultClipType: "viral_clips" as const,
  aspectRatio: "9:16" as const,
  durationMode: "auto" as const,
  durationMinSec: 20,
  durationMaxSec: 60,
  language: "en",
  qualityMode: "balanced" as const,
  autoHook: true,
  smartReframing: true,
  aiMusic: false,
  splitScreenEnabled: false,
  splitScreenPreset: null,
  splitRatio: "50:50"
} as const;

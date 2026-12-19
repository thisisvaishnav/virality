import type { TrustClaimsDto } from "./types.js";

export function formatDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatPriceFromCents(cents: number): string {
  if (cents % 100 === 0) {
    return `$${cents / 100}`;
  }
  return `$${(cents / 100).toFixed(2)}`;
}

export function buildTrustRowText(claims: TrustClaimsDto): string {
  const items: string[] = [];
  if (claims.noModelTraining) {
    items.push("Never used for training");
  }
  if (claims.deleteAnytime) {
    items.push("Delete anytime");
  }
  if (claims.noCardRequired) {
    items.push("No card required");
  }
  return items.join(" · ");
}

export interface ScoringSignalDef {
  id: string;
  label: string;
  description: string;
}

export const SCORING_SIGNALS: readonly ScoringSignalDef[] = [
  {
    id: "hook",
    label: "Hook",
    description: "Measures how quickly the opening seconds establish tension, curiosity, or a clear stake."
  },
  {
    id: "retention",
    label: "Retention",
    description: "Checks narrative pacing, turnarounds, and whether momentum holds through the clip."
  },
  {
    id: "emotion",
    label: "Emotion",
    description: "Captures conviction, surprise, humor, or vocal emphasis that keeps viewers engaged."
  },
  {
    id: "clarity",
    label: "Clarity",
    description: "Verifies the moment stands on its own without requiring the viewer to watch the full stream."
  },
  {
    id: "trend",
    label: "Trend signals",
    description: "Evaluates alignment with proven short-form framing and topic formats without promising outcomes."
  }
] as const;

export type FaqCategory = "Trial" | "Minutes" | "Privacy" | "Publishing";

export interface FaqItemDef {
  id: string;
  category: FaqCategory;
  question: string;
  answer: string;
  featuredOnHome: boolean;
  requiresNoTrainingVerification?: boolean;
}

export const FAQ_ITEMS: readonly FaqItemDef[] = [
  {
    id: "trial-how-it-works",
    category: "Trial",
    question: "How does the free trial work?",
    answer:
      "You get one free attempt without a credit card after verifying your email. It covers a short source video up to 10 processing minutes, returns up to 3 strong and diverse clips in 720p with a watermark, allows downloads, and keeps those trial assets for 24 hours.",
    featuredOnHome: true
  },
  {
    id: "trial-why-verify",
    category: "Trial",
    question: "Why do I need to verify my email before processing starts?",
    answer:
      "Email verification plus basic device/IP checks protect compute capacity from repeat trial abuse. Your pasted YouTube link and metadata stay saved across signup and verification so you land straight in Configure.",
    featuredOnHome: false
  },
  {
    id: "minutes-how-billed",
    category: "Minutes",
    question: "How are processing minutes counted?",
    answer:
      "Minutes are metered by processed source video duration, never per generated clip. Rendering is included with processed source minutes, and unused monthly minutes expire at the end of each billing cycle with zero surprise overages.",
    featuredOnHome: true
  },
  {
    id: "minutes-reprocessing-refunds",
    category: "Minutes",
    question: "What happens if I reprocess a video or if a job fails?",
    answer:
      "Reruns within a previously covered timeframe reuse the cached transcript so you are not charged again for already-processed audio. Expanding the timeframe charges only the new minutes, and processing failures caused by Virality automatically refund reserved minutes.",
    featuredOnHome: false
  },
  {
    id: "minutes-topups",
    category: "Minutes",
    question: "How do top-up minute packs and annual discounts work?",
    answer:
      "Top-up packs are optional add-ons valid for 12 months, with lower per-minute pricing on larger packs. Annual billing applies a 20% discount to Pro and Agency while keeping the same predictable monthly minute reset.",
    featuredOnHome: false
  },
  {
    id: "privacy-training-retention",
    category: "Privacy",
    question: "Is client footage used for training, and how long is it kept?",
    answer:
      "Paid accounts retain source videos for 30 days and rendered clips for 90 days (trial assets expire after 24 hours). Every client workspace keeps assets and credentials isolated, and you can delete clips, sources, or whole projects anytime—already-published social posts stay untouched. Verified processing vendors never use uploaded footage for model training.",
    featuredOnHome: true,
    requiresNoTrainingVerification: true
  },
  {
    id: "privacy-retention-deletion",
    category: "Privacy",
    question: "How long are sources and clips stored, and what happens when I delete a project?",
    answer:
      "Trial sources and clips expire after 24 hours. Paid plans keep source videos for 30 days and rendered clips for 90 days with visible countdowns. Deleting a project removes the source, transcript, clips, and draft copy in Virality without affecting already-published YouTube or Instagram posts.",
    featuredOnHome: false
  },
  {
    id: "publishing-platforms",
    category: "Publishing",
    question: "Which platforms can I publish to directly?",
    answer:
      "Virality supports direct publishing to YouTube Shorts and Instagram Reels. You can edit platform-specific titles, descriptions, and hashtags side by side on one screen and publish together or individually.",
    featuredOnHome: true
  },
  {
    id: "publishing-workspaces",
    category: "Publishing",
    question: "How do separate workspaces prevent publishing to the wrong client?",
    answer:
      "Each creator or client has an isolated workspace with saved caption styles, clip-type defaults, named presets, and visible destination labels. Duplicating a workspace copies only profile and preset settings—never OAuth tokens or connected accounts.",
    featuredOnHome: true
  }
] as const;

export function getVisibleFaqItems(noModelTrainingVerified: boolean): FaqItemDef[] {
  return FAQ_ITEMS.filter(
    (item) => !item.requiresNoTrainingVerification || noModelTrainingVerified
  );
}

export interface WorkspaceStoryProfile {
  id: string;
  workspaceName: string;
  creatorName: string;
  presetName: string;
  captionStyleLabel: string;
  captionText: string;
  accentColor: string;
  badgeText: string;
  youtubeLabel: string;
  instagramLabel: string;
  defaultsSummary: string;
}

export const WORKSPACE_STORY_PROFILES: readonly WorkspaceStoryProfile[] = [
  {
    id: "maya",
    workspaceName: "Maya Chen — Tech Stream",
    creatorName: "Maya Chen",
    presetName: "Breakdown Clean · 9:16",
    captionStyleLabel: "Crisp Studio Mono",
    captionText: "\"Here is the exact workflow change that cut review time.\"",
    accentColor: "#f8f8f0",
    badgeText: "Topic Clips · 9:16 · Stricter Quality",
    youtubeLabel: "YT Shorts · @mayachen.tech",
    instagramLabel: "IG Reels · @mayachen.clips",
    defaultsSummary: "Clip Type: Topic Clips · 30–60s · AI Music Off"
  },
  {
    id: "alex",
    workspaceName: "Alex Rivera — Live Stream",
    creatorName: "Alex Rivera",
    presetName: "Founder Deep Dive · 9:16",
    captionStyleLabel: "Bold Lime Highlight",
    captionText: "\"Most stream clips fail in the first three seconds of context.\"",
    accentColor: "#c5fa52",
    badgeText: "Viral Clips · 9:16 · Auto Hook On",
    youtubeLabel: "YT Shorts · @alexrivera.shorts",
    instagramLabel: "IG Reels · @alexrivera.live",
    defaultsSummary: "Clip Type: Viral Clips · 20–60s · Smart Reframing On"
  }
] as const;

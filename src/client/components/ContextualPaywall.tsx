import type { PaywallFeature } from "../../shared/types.js";
import { api } from "../lib/api.js";
import { navigate } from "../lib/router.js";
import "../pages/review-board.css";
import {
  Icon,
  Modal,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "./ui/index.js";

interface PaywallCopy {
  badge: string;
  title: string;
  description: string;
  includedOnTrial: string;
  unlockedOnPro: string;
}

const PAYWALL_COPY_BY_FEATURE: Record<PaywallFeature, PaywallCopy> = {
  post: {
    badge: "Direct publishing locked on Free Trial",
    title: "Publish directly to YouTube Shorts & Instagram Reels",
    description:
      "Your 720p watermarked trial clips can be downloaded directly during the 24-hour window. Direct cross-platform publishing unlocks on Pro and Agency.",
    includedOnTrial: "720p watermarked MP4 downloads for 24 hours",
    unlockedOnPro:
      "One-screen YouTube Shorts & Instagram Reels publishing, 1080p clean exports, and 300 processing min/mo"
  },
  edit: {
    badge: "Advanced editor locked on Free Trial",
    title: "Unlock crop reframing & custom brand styling",
    description:
      "You can preview basic trim boundaries and caption text edits during your free trial. Custom crop framing, fonts, caption styles, and brand colors require Pro or Agency.",
    includedOnTrial: "Basic trim boundaries and caption text edits",
    unlockedOnPro:
      "Horizontal crop reframing, custom brand kit fonts/colors, and saved client workspace presets"
  },
  ai_music: {
    badge: "AI Music locked on Free Trial",
    title: "Unlock licensed AI background music",
    description:
      "AI Music adds licensed background-audio generation cost, so it is gated to paid plans while remaining opt-in for every workspace.",
    includedOnTrial: "Auto Hook & Smart Reframing enhancements",
    unlockedOnPro:
      "Opt-in AI Music, 1080p clean exports, and 300+ monthly processing minutes"
  },
  resolution_1080p: {
    badge: "1080p export locked on Free Trial",
    title: "Export client-ready 1080p HD clips",
    description:
      "Free trial renders export at 720p with a Virality watermark. Upgrade to Pro for 1080p HD exports.",
    includedOnTrial: "720p watermarked clip downloads",
    unlockedOnPro: "1080p clean HD exports with 90-day clip retention"
  },
  clean_export: {
    badge: "Clean export locked on Free Trial",
    title: "Remove the Virality watermark",
    description:
      "Trial exports include a watermark so you can evaluate discovery quality before paying. Upgrade to export clean, client-ready clips.",
    includedOnTrial: "720p watermarked clip downloads",
    unlockedOnPro: "Zero-watermark 1080p exports across up to 3 client workspaces"
  },
  expired: {
    badge: "24-hour trial expired",
    title: "Restore access to your expired trial project",
    description:
      "Trial sources and clips expire after 24 hours. Your projects remain visible so your work is never erased, and you can continue preparing client workspaces anytime.",
    includedOnTrial: "Expired projects remain visible; workspace creation stays open",
    unlockedOnPro:
      "Restore downloads, edits, and publishing + 30-day source retention and 90-day clip retention"
  },
  source_cap: {
    badge: "10-minute trial source cap",
    title: "Process videos longer than 10 minutes",
    description:
      "Free trial runs are capped at 10 source processing minutes. Trim the processing timeframe in Configure to 10:00 or less, or upgrade for 300+ monthly minutes.",
    includedOnTrial: "Up to 10 processing minutes per trimmed timeframe",
    unlockedOnPro: "300 processing min/mo on Pro ($39/mo) or 3,000 min/mo on Agency ($149/mo)"
  },
  trial_used: {
    badge: "Free Trial attempt completed",
    title: "Your one free trial attempt has been used",
    description:
      "Each account and device receives one free trial run without a card. Upgrade to Pro or Agency to run additional videos and unlock up to 20 quality clips per source.",
    includedOnTrial: "1 free discovery run with up to 3 diverse clips",
    unlockedOnPro: "Up to 20 quality clips per run, cached reruns, and priority queue processing"
  }
};

export interface ContextualPaywallProps {
  feature: PaywallFeature | null;
  projectId?: string;
  onClose: () => void;
}

/**
 * Contextual upgrade modal displayed strictly at moments of locked user intent
 * (`Post`, `Edit`, `1080p`, `Clean export`, `Expiry`, `Source cap`).
 */
export function ContextualPaywall({
  feature,
  projectId,
  onClose
}: ContextualPaywallProps) {
  if (!feature) {
    return null;
  }

  const copy = PAYWALL_COPY_BY_FEATURE[feature];

  const handleUpgrade = () => {
    void api
      .trackEvent({
        eventName: "upgrade_clicked",
        ...(projectId ? { projectId } : {}),
        properties: { source: "contextual_paywall", feature }
      })
      .catch(() => {
        // Non-fatal analytics failure
      });
    onClose();
    navigate("/app/billing");
  };

  return (
    <div
      data-testid="contextual-paywall"
      data-paywall-feature={feature}
      className="sv-paywall-portal"
    >
      <Modal
        open
        onClose={onClose}
        size="md"
        showScrews
        showCloseButton={false}
        titleId="contextual-paywall-title"
        className="sv-paywall-modal"
        eyebrow={
          <>
            <SkeuoBadge variant="lime" size="sm">
              <StatusLed size={7} tone="lime" pulse />
              <span>{copy.badge}</span>
            </SkeuoBadge>
            <button
              type="button"
              className="skeuo-pill-tab sv-modal-close"
              aria-label="Close upgrade dialog"
              data-testid="paywall-close-btn"
              onClick={onClose}
            >
              <Icon name="close" size={16} />
              <span>Close</span>
            </button>
          </>
        }
        title={copy.title}
        subtitle={copy.description}
        footer={
          <>
            <SkeuoButton variant="tab" size="md" onClick={onClose}>
              Keep reviewing trial
            </SkeuoButton>
            <SkeuoButton
              variant="lime"
              size="md"
              data-testid="paywall-upgrade-btn"
              onClick={handleUpgrade}
            >
              <Icon name="auto_awesome" size={16} />
              <span>Upgrade to Pro ($39/mo)</span>
            </SkeuoButton>
          </>
        }
      >
        <div className="sv-grid-2">
          <RecessedWell className="sv-well-pad sv-stack-xs">
            <Typography variant="label-md" tone="muted">
              Included in Free Trial
            </Typography>
            <Typography
              variant="body-md"
              tone="default"
              style={{ fontSize: "14px", lineHeight: "20px" }}
            >
              {copy.includedOnTrial}
            </Typography>
          </RecessedWell>
          <RecessedWell
            className="sv-well-pad sv-stack-xs"
            style={{ borderColor: "rgba(184, 248, 66, 0.45)" }}
          >
            <Typography variant="label-md" tone="lime">
              Unlocked on Pro ($39/mo) &amp; Agency ($149/mo)
            </Typography>
            <Typography
              variant="body-md"
              tone="default"
              style={{ fontSize: "14px", lineHeight: "20px" }}
            >
              {copy.unlockedOnPro}
            </Typography>
          </RecessedWell>
        </div>
      </Modal>
    </div>
  );
}

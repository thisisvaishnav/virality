import { useState } from "react";
import type { WorkspaceDto } from "../../shared/types.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import {
  Banner,
  HardwareChassis,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "./ui/index.js";

export interface AutoGenerateProposalBannerProps {
  workspace: WorkspaceDto;
  onUpdated?: (workspace: WorkspaceDto) => void;
}

export function AutoGenerateProposalBanner({
  workspace,
  onUpdated
}: AutoGenerateProposalBannerProps) {
  const { refreshSession } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDecision = async (decision: "approve" | "decline" | "disable") => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.decideAutoGenerate(workspace.id, decision);
      await refreshSession();
      onUpdated?.(res.workspace);
    } catch (err: unknown) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Could not update auto-generate preference."
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (workspace.autoGenerateEnabled) {
    return (
      <HardwareChassis
        as="section"
        className="sv-well-pad sv-stack-sm"
        data-testid="auto-generate-active-badge"
      >
        <div className="sv-row-between" style={{ flexWrap: "wrap", gap: "12px" }}>
          <div className="sv-stack-xs" style={{ minWidth: 0 }}>
            <div className="sv-cluster" style={{ gap: "8px" }}>
              <SkeuoBadge variant="lime" size="sm">
                <StatusLed size={7} tone="lime" />
                <span>Auto-generate active</span>
              </SkeuoBadge>
              <Typography variant="title-md" tone="default">
                {workspace.name}
              </Typography>
            </div>
            <Typography
              variant="body-md"
              tone="muted"
              style={{ fontSize: "13px", lineHeight: "18px" }}
            >
              New analyses automatically queue clip renders for your Approval Board.
            </Typography>
          </div>
          <SkeuoButton
            variant="tab"
            size="sm"
            data-testid="disable-auto-generate-btn"
            disabled={submitting}
            onClick={() => void handleDecision("disable")}
          >
            Disable auto-generate
          </SkeuoButton>
        </div>

        {error ? (
          <Banner tone="danger" role="alert">
            {error}
          </Banner>
        ) : null}
      </HardwareChassis>
    );
  }

  if (!workspace.autoGenerateSuggestedAt) {
    return null;
  }

  return (
    <HardwareChassis
      as="section"
      showScrews
      screwSize="sm"
      className="sv-card-pad sv-stack-md"
      style={{ borderColor: "rgba(184, 248, 66, 0.45)" }}
      data-testid="auto-generate-proposal-banner"
    >
      <div className="sv-stack-xs">
        <div>
          <SkeuoBadge variant="lime" size="sm">
            <StatusLed size={7} tone="lime" pulse />
            <span>Workspace suggestion · Requires your approval</span>
          </SkeuoBadge>
        </div>
        <Typography as="h2" variant="title-md" tone="default">
          Enable auto-generate mode for {workspace.name}?
        </Typography>
        <Typography as="p" variant="body-md" tone="muted">
          You ran {workspace.unchangedRunsCount} consecutive workflows in{" "}
          <strong>{workspace.name}</strong> without altering generated moments or
          configuration. Auto-generate will automatically start rendering top clips after
          discovery while keeping publishing under your control.
        </Typography>
      </div>

      {error ? (
        <Banner tone="danger" role="alert">
          {error}
        </Banner>
      ) : null}

      <div className="sv-cluster" style={{ gap: "10px" }}>
        <SkeuoButton
          variant="lime"
          size="sm"
          data-testid="approve-auto-generate-btn"
          disabled={submitting}
          onClick={() => void handleDecision("approve")}
        >
          {submitting ? "Updating..." : "Approve & enable auto-generate"}
        </SkeuoButton>
        <SkeuoButton
          variant="tab"
          size="sm"
          data-testid="decline-auto-generate-btn"
          disabled={submitting}
          onClick={() => void handleDecision("decline")}
        >
          Keep manual moment review
        </SkeuoButton>
      </div>
    </HardwareChassis>
  );
}

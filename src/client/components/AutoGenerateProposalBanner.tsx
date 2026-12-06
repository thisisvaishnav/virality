import { useState } from "react";
import type { WorkspaceDto } from "../../shared/types.js";
import { ApiClientError, api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";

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
      <div className="card-subtle row-between" data-testid="auto-generate-active-badge">
        <div className="stack-sm" style={{ gap: "2px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <span className="badge badge-lime">Auto-generate active</span>
            <strong>{workspace.name}</strong>
          </div>
          <span className="muted" style={{ fontSize: "0.8125rem" }}>
            New analyses automatically queue clip renders for your Approval Board.
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="disable-auto-generate-btn"
          disabled={submitting}
          onClick={() => void handleDecision("disable")}
        >
          Disable auto-generate
        </button>
      </div>
    );
  }

  if (!workspace.autoGenerateSuggestedAt) {
    return null;
  }

  return (
    <section
      className="card stack-sm"
      style={{ borderColor: "rgba(197, 250, 82, 0.45)" }}
      data-testid="auto-generate-proposal-banner"
    >
      <div className="row-between">
        <div className="stack-sm" style={{ gap: "4px" }}>
          <span className="badge badge-lime" style={{ alignSelf: "flex-start" }}>
            Workspace suggestion · Requires your approval
          </span>
          <h2 style={{ margin: 0, fontSize: "1.0625rem" }}>
            Enable auto-generate mode for {workspace.name}?
          </h2>
          <p className="muted" style={{ margin: 0, fontSize: "0.875rem" }}>
            You ran {workspace.unchangedRunsCount} consecutive workflows in{" "}
            <strong>{workspace.name}</strong> without altering generated moments or
            configuration. Auto-generate will automatically start rendering top clips after
            discovery while keeping publishing under your control.
          </p>
        </div>
      </div>

      {error ? (
        <p className="error-text" style={{ margin: 0 }}>
          {error}
        </p>
      ) : null}

      <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          data-testid="approve-auto-generate-btn"
          disabled={submitting}
          onClick={() => void handleDecision("approve")}
        >
          {submitting ? "Updating..." : "Approve & enable auto-generate"}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="decline-auto-generate-btn"
          disabled={submitting}
          onClick={() => void handleDecision("decline")}
        >
          Keep manual moment review
        </button>
      </div>
    </section>
  );
}

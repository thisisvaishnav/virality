import { PLANS } from "../../../shared/plans.js";
import type { WorkspaceLimitsDto } from "../../../shared/types.js";
import {
  HardwareChassis,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  Typography
} from "../ui/index.js";

export interface WorkspaceCapacityCardProps {
  limits: WorkspaceLimitsDto;
  isOwner: boolean;
}

/**
 * Displays Account Workspace capacity, plan allowance, and an upgrade prompt
 * for the Account Owner when the plan cap is reached.
 */
export function WorkspaceCapacityCard({
  limits,
  isOwner
}: WorkspaceCapacityCardProps) {
  return (
    <HardwareChassis
      as="section"
      showScrews
      screwSize="sm"
      className="sv-card-pad sv-stack-sm"
    >
      <div className="sv-row-between-wrap">
        <Typography as="h2" variant="title-lg" tone="default">
          Workspace capacity
        </Typography>
        <SkeuoBadge
          variant="lime"
          size="sm"
          className="sv-tabular"
          data-testid="workspace-capacity-badge"
        >
          {limits.enforcesCap
            ? `${limits.usedWorkspaces}/${limits.maxWorkspaces} workspaces`
            : `${limits.usedWorkspaces} prepared (Trial prep)`}
        </SkeuoBadge>
      </div>
      <Typography as="p" variant="body-md" tone="muted">
        {limits.plan === "free_trial"
          ? "Free Trial includes 1 active Workspace and lets you prepare additional client setups before upgrading."
          : `${PLANS[limits.plan].name} includes up to ${limits.maxWorkspaces} isolated client Workspaces.`}
      </Typography>
      {limits.enforcesCap && !limits.canCreateMore && isOwner ? (
        <RecessedWell className="sv-wb-list-item">
          <Typography variant="label-sm" tone="muted" tabularNums>
            Workspace limit reached ({limits.usedWorkspaces}/{limits.maxWorkspaces}).
          </Typography>
          <SkeuoButton to="/dashboard/billing" variant="lime" size="sm">
            Upgrade plan
          </SkeuoButton>
        </RecessedWell>
      ) : null}
    </HardwareChassis>
  );
}

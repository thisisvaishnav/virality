import { SkeuoButton, SuspendedState } from "./ui/index.js";

const DEFAULT_SUSPENDED_DESCRIPTION =
  "Your Member Seat is currently suspended. Ask the Account Owner to reactivate Agency Seats.";

export interface SuspendedSeatScreenProps {
  description?: string | null;
  onSignOut: () => void;
}

/**
 * Shared suspended Member Seat screen rendered across auth gates and invite/callback pages.
 */
export function SuspendedSeatScreen({
  description,
  onSignOut
}: SuspendedSeatScreenProps) {
  return (
    <div className="sv-auth-stage-md">
      <SuspendedState
        testId="seat-suspended-screen"
        badge="Seat suspended"
        title="Member Seat suspended"
        message={description ?? DEFAULT_SUSPENDED_DESCRIPTION}
        action={
          <SkeuoButton variant="lime" onClick={onSignOut}>
            Sign out
          </SkeuoButton>
        }
      />
    </div>
  );
}

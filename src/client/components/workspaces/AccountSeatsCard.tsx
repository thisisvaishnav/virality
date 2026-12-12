import { useState, type FormEvent } from "react";
import { PLANS } from "../../../shared/plans.js";
import type { SeatStatus, WorkspaceSeatSummaryDto } from "../../../shared/types.js";
import {
  Banner,
  HardwareChassis,
  Input,
  RecessedWell,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography,
  type SkeuoBadgeVariant,
  type StatusLedTone
} from "../ui/index.js";

const SEAT_STATUS_META: Record<
  SeatStatus,
  { label: string; badgeVariant: SkeuoBadgeVariant; ledTone: StatusLedTone }
> = {
  active: { label: "Active", badgeVariant: "lime", ledTone: "lime" },
  invited: { label: "Invited (pending)", badgeVariant: "warning", ledTone: "warning" },
  suspended: { label: "Suspended", badgeVariant: "danger", ledTone: "danger" }
};

export interface AccountSeatsCardProps {
  seats: WorkspaceSeatSummaryDto | null;
  isOwner: boolean;
  busyKey: string | null;
  onAddSeat: (email: string, name?: string) => Promise<boolean>;
  onRemoveSeat: (seatId: string) => void;
  onResendInvite: (seatId: string) => void;
  canBuyExtraSeat: boolean;
  onBuyExtraSeat: () => void;
}

/**
 * Account Seat roster, Member invitation form, and add-on Seat purchasing for
 * the Account Owner; renders an informational boundary banner for Members.
 */
export function AccountSeatsCard({
  seats,
  isOwner,
  busyKey,
  onAddSeat,
  onRemoveSeat,
  onResendInvite,
  canBuyExtraSeat,
  onBuyExtraSeat
}: AccountSeatsCardProps) {
  const [seatEmail, setSeatEmail] = useState("");
  const [seatName, setSeatName] = useState("");

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!seatEmail.trim()) {
      return;
    }
    const added = await onAddSeat(seatEmail.trim(), seatName.trim() || undefined);
    if (added) {
      setSeatEmail("");
      setSeatName("");
    }
  };

  return (
    <HardwareChassis
      as="section"
      showScrews
      screwSize="sm"
      className="sv-card-pad sv-stack-sm"
      data-testid="workspaces-seat-panel"
    >
      <div className="sv-row-between-wrap">
        <Typography as="h2" variant="title-lg" tone="default">
          Account Seats
        </Typography>
        {isOwner && seats ? (
          <SkeuoBadge
            variant="neutral"
            size="sm"
            className="sv-tabular"
            data-testid="seat-capacity-badge"
          >
            {seats.usedSeats}/{seats.totalSeats} seats
            {seats.extraSeats > 0
              ? ` (${seats.includedSeats} + ${seats.extraSeats} add-on)`
              : ""}
          </SkeuoBadge>
        ) : null}
      </div>

      {isOwner && seats ? (
        <>
          <div className="sv-stack-sm">
            {seats.seats.map((seat) => {
              const statusMeta = SEAT_STATUS_META[seat.status];
              return (
                <RecessedWell
                  key={seat.id}
                  className="sv-wb-list-item"
                  data-testid={`seat-row-${seat.id}`}
                >
                  <div className="sv-stack-xs sv-min-0">
                    <Typography variant="title-md" tone="default">
                      {seat.name}
                    </Typography>
                    <Typography
                      variant="label-sm"
                      tone="muted"
                      className="sv-break-all"
                    >
                      {seat.email}
                    </Typography>
                  </div>

                  <div className="sv-cluster sv-gap-sm">
                    {seat.isOwner ? (
                      <SkeuoBadge variant="lime" size="sm">
                        <StatusLed size={7} tone="lime" />
                        <span>Account Owner</span>
                      </SkeuoBadge>
                    ) : (
                      <>
                        <SkeuoBadge
                          variant={statusMeta.badgeVariant}
                          size="sm"
                          data-testid={`seat-status-${seat.id}`}
                        >
                          <StatusLed size={7} tone={statusMeta.ledTone} />
                          <span>{statusMeta.label}</span>
                        </SkeuoBadge>
                        {seat.status === "invited" ? (
                          <SkeuoButton
                            variant="tab"
                            size="sm"
                            data-testid={`resend-seat-${seat.id}`}
                            disabled={busyKey === `resend_seat_${seat.id}`}
                            onClick={() => onResendInvite(seat.id)}
                          >
                            {busyKey === `resend_seat_${seat.id}`
                              ? "Sending..."
                              : "Resend invite"}
                          </SkeuoButton>
                        ) : null}
                        <SkeuoButton
                          variant="danger"
                          size="sm"
                          disabled={busyKey === `rem_seat_${seat.id}`}
                          onClick={() => onRemoveSeat(seat.id)}
                        >
                          Remove
                        </SkeuoButton>
                      </>
                    )}
                  </div>
                </RecessedWell>
              );
            })}
          </div>

          <form className="sv-wb-inline-form" onSubmit={handleSubmit}>
            <div className="sv-wb-seat-email-field">
              <Input
                type="email"
                aria-label="Member email"
                placeholder="member@agency.com"
                value={seatEmail}
                onChange={(event) => setSeatEmail(event.target.value)}
                required
              />
            </div>
            <div className="sv-wb-seat-name-field">
              <Input
                type="text"
                aria-label="Member name"
                placeholder="Name (optional)"
                value={seatName}
                onChange={(event) => setSeatName(event.target.value)}
              />
            </div>
            <SkeuoButton
              type="submit"
              variant="lime"
              size="sm"
              data-testid="add-seat-btn"
              disabled={busyKey === "add_seat"}
            >
              Add seat
            </SkeuoButton>
          </form>

          {seats.plan === "agency" ? (
            <div className="sv-row-between-wrap">
              <Typography variant="label-sm" tone="muted" tabularNums>
                Agency includes 3 seats. Extra seats are $29/mo each.
              </Typography>
              <SkeuoButton
                variant="tab"
                size="sm"
                data-testid="buy-extra-seat-btn"
                disabled={!canBuyExtraSeat || busyKey === "buy_extra_seat"}
                onClick={onBuyExtraSeat}
              >
                {canBuyExtraSeat ? "+1 extra seat ($29/mo)" : "Seat purchases unavailable"}
              </SkeuoButton>
            </div>
          ) : (
            <div className="sv-row-between-wrap">
              <Typography variant="label-sm" tone="muted" tabularNums>
                {PLANS[seats.plan].name} includes 1 seat. Agency unlocks 3 included seats
                + add-on seat support.
              </Typography>
              <SkeuoButton to="/dashboard/billing" variant="tab" size="sm">
                Billing
              </SkeuoButton>
            </div>
          )}
        </>
      ) : (
        <Banner
          tone="info"
          role="status"
          testId="member-owner-controls-note"
        >
          Account owner controls billing, seats, and workspace deletion.
        </Banner>
      )}
    </HardwareChassis>
  );
}

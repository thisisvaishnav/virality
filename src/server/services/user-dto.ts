import { z } from "zod";
import { BILLING_INTERVALS, PLAN_TIERS, type UserDto } from "../../shared/types.js";

export const userRowSchema = z.object({
  id: z.string(),
  email: z.string(),
  email_verified_at: z.string().nullable(),
  plan: z.enum(PLAN_TIERS),
  billing_interval: z.enum(BILLING_INTERVALS).nullable(),
  billing_cycle_start: z.string().nullable(),
  billing_cycle_end: z.string().nullable(),
  extra_seats: z.number(),
  hide_waiting_game: z.number(),
  created_at: z.string()
});

export function toUserDto(raw: unknown): UserDto {
  const row = userRowSchema.parse(raw);
  return {
    id: row.id,
    email: row.email,
    emailVerified: row.email_verified_at !== null,
    plan: row.plan,
    billingInterval: row.billing_interval,
    billingCycleStart: row.billing_cycle_start,
    billingCycleEnd: row.billing_cycle_end,
    extraSeats: row.extra_seats,
    hideWaitingGame: row.hide_waiting_game === 1,
    createdAt: row.created_at
  };
}

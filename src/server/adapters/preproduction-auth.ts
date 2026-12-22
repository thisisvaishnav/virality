import type { AuthAdminPort } from "./ports.js";
import { AppError } from "../services/errors.js";

export function preproductionIdentityReadOnly(): never {
  throw new AppError(403, "PREPRODUCTION_IDENTITY_READ_ONLY",
    "Identity administration is disabled in pre-production because sign-in is shared with production.");
}

/** Pre-production may resolve shared identities, but cannot invite or delete them. */
export function protectSharedAuthIdentities(admin: AuthAdminPort): AuthAdminPort {
  return {
    getUserById: id => admin.getUserById(id),
    findUserByEmail: email => admin.findUserByEmail(email),
    inviteUserByEmail: async () => preproductionIdentityReadOnly(),
    deleteUser: async () => preproductionIdentityReadOnly()
  };
}

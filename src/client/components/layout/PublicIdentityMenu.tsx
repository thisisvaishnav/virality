import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { SessionActorDto } from "../../../shared/types.js";
import { Link } from "../../lib/router.js";
import { Icon, type MaterialIconName } from "../ui/index.js";

export interface PublicIdentityMenuDestination {
  label: string;
  to: string;
  icon: MaterialIconName;
}

export type PublicIdentityState =
  | { kind: "active"; actor: SessionActorDto }
  | { kind: "suspended"; email: string | null };

export interface PublicIdentityMenuProps {
  identity: PublicIdentityState;
  onSignOut: () => Promise<void> | void;
  defaultOpen?: boolean;
  onBeforeOpen?: () => void;
}

/**
 * Returns the authenticated Workspace destinations for the public header Identity menu.
 * Suspended Seats only link to `/dashboard` status; Billing is gated to the Account Owner (`actor.isOwner`).
 */
export function getPublicIdentityDestinations(
  identity: PublicIdentityState
): readonly PublicIdentityMenuDestination[] {
  if (identity.kind === "suspended") {
    return [{ label: "View seat status", to: "/dashboard", icon: "warning" }];
  }
  const { actor } = identity;
  const destinations: PublicIdentityMenuDestination[] = [
    { label: "Dashboard", to: "/dashboard", icon: "movie" },
    { label: "Workspaces", to: "/dashboard/workspaces", icon: "workspaces" },
    { label: "Approval Board", to: "/dashboard/board", icon: "check_circle" }
  ];
  if (actor.isOwner) {
    destinations.push({ label: "Billing", to: "/dashboard/billing", icon: "credit_card" });
  }
  return destinations;
}

/**
 * Compact circular Identity menu trigger and dark skeuomorphic dropdown for public headers.
 */
export function PublicIdentityMenu({
  identity,
  onSignOut,
  defaultOpen = false,
  onBeforeOpen
}: PublicIdentityMenuProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const closeMenu = useCallback(() => setIsOpen(false), []);

  const toggleMenu = useCallback(() => {
    if (!isOpen) {
      onBeforeOpen?.();
    }
    setIsOpen((prev) => !prev);
  }, [isOpen, onBeforeOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !containerRef.current?.contains(target)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const destinations = getPublicIdentityDestinations(identity);
  const displayEmail =
    identity.kind === "active"
      ? identity.actor.email
      : identity.email?.trim() || "Suspended Seat";

  const handleSignOutClick = () => {
    setIsOpen(false);
    void onSignOut();
  };

  return (
    <div ref={containerRef} className="sv-identity-menu-wrap">
      <button
        ref={triggerRef}
        type="button"
        className={`skeuo-pill-tab sv-identity-trigger ${isOpen ? "skeuo-pill-tab-active" : ""}`}
        data-testid="public-identity-trigger"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        aria-label="Identity menu"
        onClick={toggleMenu}
      >
        <Icon name="person" size={18} />
      </button>

      {isOpen ? (
        <div
          id={menuId}
          role="menu"
          aria-label="Identity menu"
          className="skeuo-chassis sv-identity-dropdown"
          data-testid="public-identity-dropdown"
        >
          <div className="sv-identity-header" title={displayEmail}>
            <Icon name="person" size={16} className="sv-identity-header-icon" />
            <span className="sv-identity-email">{displayEmail}</span>
          </div>

          <div className="sv-identity-menu-list">
            {destinations.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                role="menuitem"
                className="sv-identity-menu-item"
                onClick={closeMenu}
              >
                <Icon name={item.icon} size={16} className="sv-identity-item-icon" />
                <span>{item.label}</span>
              </Link>
            ))}
          </div>

          <div className="sv-identity-divider" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="sv-identity-menu-item sv-identity-signout"
            onClick={handleSignOutClick}
          >
            <Icon name="logout" size={16} className="sv-identity-item-icon" />
            <span>Sign out</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

import { useEffect, useId, type MouseEvent, type ReactNode } from "react";
import { HardwareChassis } from "./Card.js";
import { Icon } from "./Icon.js";
import { Typography } from "./Typography.js";

export type ModalSize = "sm" | "md" | "lg";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  titleId?: string;
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  size?: ModalSize;
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
  closeDisabled?: boolean;
  closeButtonLabel?: string;
  closeButtonAriaLabel?: string;
  closeButtonTestId?: string;
  showCloseButton?: boolean;
  showScrews?: boolean;
  testId?: string;
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Modal({
  open,
  onClose,
  title,
  titleId,
  eyebrow,
  subtitle,
  size = "md",
  closeOnBackdrop = true,
  closeOnEsc = true,
  closeDisabled = false,
  closeButtonLabel = "Close",
  closeButtonAriaLabel,
  closeButtonTestId,
  showCloseButton = true,
  showScrews = true,
  testId,
  footer,
  className,
  children
}: ModalProps) {
  const generatedTitleId = useId();
  const resolvedTitleId = titleId ?? generatedTitleId;

  useEffect(() => {
    if (!open || !closeOnEsc) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !closeDisabled) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, closeOnEsc, closeDisabled, onClose]);

  if (!open) {
    return null;
  }

  const handleBackdropClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && closeOnBackdrop && !closeDisabled) {
      onClose();
    }
  };

  return (
    <div
      className="sv-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={title ? resolvedTitleId : undefined}
      data-testid={testId}
      onClick={handleBackdropClick}
    >
      <HardwareChassis
        showScrews={showScrews}
        screwSize="md"
        className={["sv-modal-panel", `sv-modal-${size}`, className ?? ""]
          .filter(Boolean)
          .join(" ")}
      >
        {eyebrow || title || showCloseButton ? (
          <div className="sv-modal-header">
            <div className="sv-modal-title-group">
              {eyebrow ? <div className="sv-modal-eyebrow">{eyebrow}</div> : null}
              {title ? (
                <Typography
                  as="h2"
                  variant="title-lg"
                  tone="default"
                  className="sv-modal-title"
                >
                  <span id={resolvedTitleId}>{title}</span>
                </Typography>
              ) : null}
              {subtitle ? (
                <Typography as="p" variant="body-md" tone="muted">
                  {subtitle}
                </Typography>
              ) : null}
            </div>
            {showCloseButton ? (
              <button
                type="button"
                className="skeuo-pill-tab sv-modal-close"
                aria-label={closeButtonAriaLabel ?? closeButtonLabel}
                data-testid={closeButtonTestId}
                disabled={closeDisabled}
                onClick={onClose}
              >
                <Icon name="close" size={16} />
                <span>{closeButtonLabel}</span>
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="sv-modal-body">{children}</div>

        {footer ? <div className="sv-modal-footer">{footer}</div> : null}
      </HardwareChassis>
    </div>
  );
}

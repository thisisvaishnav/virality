import { useState } from "react";
import {
  Field,
  HardwareChassis,
  Icon,
  Input,
  Modal,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  Typography
} from "../ui/index.js";

export interface AccountDeletionSectionProps {
  deleting: boolean;
  onConfirmDelete: (confirmationText: string) => Promise<void>;
}

/**
 * Owner-only Account deletion section and explicit "DELETE" confirmation modal.
 */
export function AccountDeletionSection({
  deleting,
  onConfirmDelete
}: AccountDeletionSectionProps) {
  const [open, setOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");

  return (
    <>
      <HardwareChassis
        as="section"
        showScrews
        screwSize="sm"
        className="sv-card-pad sv-stack-sm"
        data-testid="account-deletion-section"
      >
        <div className="sv-row-between-wrap">
          <div className="sv-stack-xs sv-flex-wide">
            <Typography as="h2" variant="title-lg" tone="default">
              Delete Account
            </Typography>
            <Typography as="p" variant="body-md" tone="muted">
              Permanently delete this Account, all Workspaces, sources, clips, billing
              records, and all associated Member Identities.
            </Typography>
          </div>
          <SkeuoButton
            variant="danger"
            size="sm"
            data-testid="delete-account-btn"
            onClick={() => {
              setConfirmText("");
              setOpen(true);
            }}
          >
            <Icon name="delete" size={14} />
            <span>Delete account</span>
          </SkeuoButton>
        </div>
      </HardwareChassis>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        closeDisabled={deleting}
        size="sm"
        showScrews
        testId="delete-account-modal"
        titleId="delete-account-modal-title"
        eyebrow={
          <SkeuoBadge variant="danger" size="sm">
            <StatusLed size={7} tone="danger" />
            <span>Permanent action</span>
          </SkeuoBadge>
        }
        title="Delete your Virality Account?"
        subtitle={
          <>
            This permanently purges your Account, Workspaces, footage, clips, and Seats.
            Type <strong>DELETE</strong> to confirm.
          </>
        }
        footer={
          <>
            <SkeuoButton
              variant="tab"
              size="md"
              data-testid="cancel-delete-account-btn"
              disabled={deleting}
              onClick={() => setOpen(false)}
            >
              Cancel
            </SkeuoButton>
            <SkeuoButton
              variant="danger"
              size="md"
              data-testid="confirm-delete-account-btn"
              disabled={deleting || confirmText.trim().toUpperCase() !== "DELETE"}
              onClick={() => void onConfirmDelete(confirmText.trim())}
            >
              <Icon name="delete" size={15} />
              <span>{deleting ? "Deleting..." : "Delete account permanently"}</span>
            </SkeuoButton>
          </>
        }
      >
        <Field htmlFor="delete-account-confirm-input" label="Confirmation">
          <Input
            id="delete-account-confirm-input"
            type="text"
            placeholder="DELETE"
            value={confirmText}
            onChange={(event) => setConfirmText(event.target.value)}
          />
        </Field>
      </Modal>
    </>
  );
}

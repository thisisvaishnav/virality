import type { FormEventHandler, InputHTMLAttributes, ReactNode } from "react";
import { Icon } from "./Icon.js";
import { Typography } from "./Typography.js";

export interface RecessedInputBarProps {
  folderTab?: {
    label: string;
    href: string;
    icon?: ReactNode;
  };
  leadingIcon?: ReactNode;
  inputProps: InputHTMLAttributes<HTMLInputElement>;
  submitLabel: string;
  submitLoadingLabel?: string;
  loading?: boolean;
  disabled?: boolean;
  onSubmit: FormEventHandler<HTMLFormElement>;
  belowHint?: ReactNode;
  feedback?: ReactNode;
}

export function RecessedInputBar({
  folderTab,
  leadingIcon,
  inputProps,
  submitLabel,
  submitLoadingLabel,
  loading = false,
  disabled = false,
  onSubmit,
  belowHint,
  feedback
}: RecessedInputBarProps) {
  const { id, "aria-label": ariaLabel, ...restInputProps } = inputProps;

  return (
    <div className="sv-input-wrap">
      {folderTab ? (
        <a href={folderTab.href} className="skeuo-pill-tab sv-folder-tab">
          {folderTab.icon}
          <Typography variant="label-lg" tone="lime">
            {folderTab.label}
          </Typography>
        </a>
      ) : null}

      <form onSubmit={onSubmit} noValidate className="skeuo-well sv-pill-form">
        <span className="sv-pill-lime-rail" aria-hidden="true" />

        {leadingIcon}

        {id && ariaLabel ? (
          <label htmlFor={id} className="sr-only">
            {ariaLabel}
          </label>
        ) : null}

        <input
          id={id}
          aria-label={ariaLabel}
          className="sv-pill-input"
          {...restInputProps}
          disabled={disabled || restInputProps.disabled}
        />

        <button
          type="submit"
          disabled={loading || disabled}
          data-component-id="button-primary"
          data-component-type="button"
          data-component-variant="primary"
          className="skeuo-btn-lime sv-btn sv-btn-md sv-btn-tight sv-shrink-0"
        >
          <Typography variant="label-lg" tone="inverse">
            {loading && submitLoadingLabel ? submitLoadingLabel : submitLabel}
          </Typography>
          <Icon name="chevron_right" size={18} />
        </button>
      </form>

      {belowHint ? <div className="sv-pill-helper-row">{belowHint}</div> : null}

      {feedback}
    </div>
  );
}

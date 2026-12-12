import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes
} from "react";
import { Input as StudioInput, NativeSelect, Textarea as StudioTextarea, useStudioPrimitives } from "../shadcn/primitives.js";
import { Icon } from "./Icon.js";

export interface FieldProps {
  htmlFor?: string;
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  labelAction?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Field({
  htmlFor,
  label,
  hint,
  error,
  required = false,
  labelAction,
  className,
  children
}: FieldProps) {
  return (
    <div className={["sv-field", className ?? ""].filter(Boolean).join(" ")}>
      {label || labelAction ? (
        <div className="sv-field-header">
          {label ? (
            <label htmlFor={htmlFor} className="sv-field-label">
              <span>{label}</span>
              {required ? (
                <span className="sv-field-required" aria-hidden="true">
                  *
                </span>
              ) : null}
            </label>
          ) : (
            <span />
          )}
          {labelAction ? <div className="sv-field-action">{labelAction}</div> : null}
        </div>
      ) : null}
      {children}
      {hint ? <p className="sv-field-hint">{hint}</p> : null}
      {error ? (
        <p className="sv-field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  error?: boolean | string;
  leadingIcon?: ReactNode;
  trailingElement?: ReactNode;
  wrapperClassName?: string;
}

export function Input({
  error,
  leadingIcon,
  trailingElement,
  wrapperClassName,
  className,
  ...rest
}: InputProps) {
  const hasError = Boolean(error);
  const InputSurface = useStudioPrimitives() ? StudioInput : "input";

  if (leadingIcon || trailingElement) {
    return (
      <div
        className={[
          "skeuo-well",
          "sv-input-shell",
          hasError ? "sv-control-error" : "",
          wrapperClassName ?? ""
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {leadingIcon ? <span className="sv-input-adornment">{leadingIcon}</span> : null}
        <InputSurface
          className={["sv-input-inner", className ?? ""].filter(Boolean).join(" ")}
          aria-invalid={hasError || rest["aria-invalid"] ? true : undefined}
          {...rest}
        />
        {trailingElement ? (
          <span className="sv-input-adornment">{trailingElement}</span>
        ) : null}
      </div>
    );
  }

  return (
    <InputSurface
      className={[
        "skeuo-well",
        "sv-input",
        hasError ? "sv-control-error" : "",
        className ?? ""
      ]
        .filter(Boolean)
        .join(" ")}
      aria-invalid={hasError || rest["aria-invalid"] ? true : undefined}
      {...rest}
    />
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  error?: boolean | string;
}

export function Textarea({ error, className, ...rest }: TextareaProps) {
  const hasError = Boolean(error);
  const TextareaSurface = useStudioPrimitives() ? StudioTextarea : "textarea";

  return (
    <TextareaSurface
      className={[
        "skeuo-well",
        "sv-textarea",
        hasError ? "sv-control-error" : "",
        className ?? ""
      ]
        .filter(Boolean)
        .join(" ")}
      aria-invalid={hasError || rest["aria-invalid"] ? true : undefined}
      {...rest}
    />
  );
}

export interface SelectOptionItem {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  error?: boolean | string;
  options?: readonly SelectOptionItem[];
  wrapperClassName?: string;
}

export function Select({
  error,
  options,
  wrapperClassName,
  className,
  children,
  ...rest
}: SelectProps) {
  const hasError = Boolean(error);
  const SelectSurface = useStudioPrimitives() ? NativeSelect : "select";

  return (
    <div
      className={["sv-select-wrap", wrapperClassName ?? ""].filter(Boolean).join(" ")}
    >
      <SelectSurface
        className={[
          "skeuo-well",
          "sv-select",
          hasError ? "sv-control-error" : "",
          className ?? ""
        ]
          .filter(Boolean)
          .join(" ")}
        aria-invalid={hasError || rest["aria-invalid"] ? true : undefined}
        {...rest}
      >
        {children ??
          options?.map((opt) => (
            <option key={opt.value} value={opt.value} disabled={opt.disabled}>
              {opt.label}
            </option>
          ))}
      </SelectSurface>
      <Icon name="expand_more" size={16} className="sv-select-chevron" />
    </div>
  );
}

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label?: ReactNode;
  description?: ReactNode;
  wrapperClassName?: string;
}

export function Checkbox({
  id,
  label,
  description,
  wrapperClassName,
  className,
  ...rest
}: CheckboxProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;

  return (
    <label
      htmlFor={controlId}
      className={["skeuo-well", "sv-check-row", wrapperClassName ?? ""]
        .filter(Boolean)
        .join(" ")}
    >
      <input
        id={controlId}
        type="checkbox"
        className={["sv-checkbox-input", className ?? ""].filter(Boolean).join(" ")}
        {...rest}
      />
      {label || description ? (
        <span className="sv-check-copy">
          {label ? <span className="sv-check-label">{label}</span> : null}
          {description ? <span className="sv-check-description">{description}</span> : null}
        </span>
      ) : null}
    </label>
  );
}

export interface SwitchProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "role"> {
  label?: ReactNode;
  description?: ReactNode;
  wrapperClassName?: string;
}

export function Switch({
  id,
  label,
  description,
  wrapperClassName,
  className,
  ...rest
}: SwitchProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;

  return (
    <label
      htmlFor={controlId}
      className={["skeuo-well", "sv-switch-row", wrapperClassName ?? ""]
        .filter(Boolean)
        .join(" ")}
    >
      <span className="sv-check-copy">
        {label ? <span className="sv-check-label">{label}</span> : null}
        {description ? <span className="sv-check-description">{description}</span> : null}
      </span>
      <span className="sv-switch-track-wrap">
        <input
          id={controlId}
          type="checkbox"
          role="switch"
          className={["sv-switch-input", className ?? ""].filter(Boolean).join(" ")}
          {...rest}
        />
        <span className="sv-switch-track" aria-hidden="true">
          <span className="sv-switch-thumb" />
        </span>
      </span>
    </label>
  );
}

export interface RangeSliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label?: ReactNode;
  valueLabel?: ReactNode;
  wrapperClassName?: string;
}

export function RangeSlider({
  id,
  label,
  valueLabel,
  wrapperClassName,
  className,
  ...rest
}: RangeSliderProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;

  return (
    <div className={["sv-slider-field", wrapperClassName ?? ""].filter(Boolean).join(" ")}>
      {label || valueLabel !== undefined ? (
        <div className="sv-field-header">
          {label ? (
            <label htmlFor={controlId} className="sv-field-label">
              {label}
            </label>
          ) : (
            <span />
          )}
          {valueLabel !== undefined ? (
            <span className="sv-type-label-md sv-tone-lime sv-tabular">{valueLabel}</span>
          ) : null}
        </div>
      ) : null}
      <input
        id={controlId}
        type="range"
        className={["sv-slider-input", className ?? ""].filter(Boolean).join(" ")}
        {...rest}
      />
    </div>
  );
}

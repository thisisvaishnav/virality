import type { KeyboardEvent, ReactNode } from "react";

export interface SegmentedTabItem<T extends string = string> {
  value: T;
  label: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
  testId?: string;
}

export interface SegmentedTabsProps<T extends string = string> {
  items: readonly SegmentedTabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: "sm" | "md";
  fullWidth?: boolean;
  className?: string;
}

export function SegmentedTabs<T extends string = string>({
  items,
  value,
  onChange,
  ariaLabel,
  size = "md",
  fullWidth = false,
  className
}: SegmentedTabsProps<T>) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    const enabled = items.filter((item) => !item.disabled);
    if (enabled.length === 0) {
      return;
    }
    const currentItem = items[index];
    const currentEnabledIndex = currentItem
      ? enabled.findIndex((item) => item.value === currentItem.value)
      : -1;
    if (currentEnabledIndex === -1) {
      return;
    }
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextItem = enabled[(currentEnabledIndex + delta + enabled.length) % enabled.length];
    if (nextItem) {
      onChange(nextItem.value);
    }
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={[
        "skeuo-well",
        "sv-segmented",
        `sv-segmented-${size}`,
        fullWidth ? "sv-segmented-full" : "",
        className ?? ""
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {items.map((item, idx) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={item.disabled}
            data-testid={item.testId}
            tabIndex={active ? 0 : -1}
            className={[
              "sv-segmented-tab",
              active ? "skeuo-pill-tab-active sv-segmented-tab-active" : ""
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => onChange(item.value)}
            onKeyDown={(event) => handleKeyDown(event, idx)}
          >
            <span>{item.label}</span>
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}

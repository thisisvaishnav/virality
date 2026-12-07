import type { ReactNode } from "react";
import { Icon } from "./Icon.js";
import { Typography } from "./Typography.js";

export interface AccordionItemData {
  id: string;
  question: string;
  answer: string;
  defaultOpen?: boolean;
}

export function AccordionGroup({
  children,
  className
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-component-id="accordion-group"
      data-component-type="accordion"
      data-component-variant="group"
      className={["sv-accordion-group", className ?? ""].filter(Boolean).join(" ")}
    >
      {children}
    </div>
  );
}

export function AccordionItem({
  question,
  answer,
  defaultOpen = false,
  testId
}: {
  question: string;
  answer: string;
  defaultOpen?: boolean;
  testId?: string;
}) {
  return (
    <details
      className="skeuo-chassis sv-accordion-item"
      open={defaultOpen}
      data-testid={testId}
    >
      <summary className="sv-accordion-summary">
        <Typography variant="title-md" tone="default">
          {question}
        </Typography>
        <span className="skeuo-pill-tab sv-accordion-chevron-box">
          <Icon name="expand_more" size={18} className="sv-accordion-chevron" />
        </span>
      </summary>
      <div className="sv-accordion-body">
        <Typography as="p" variant="body-md" tone="muted">
          {answer}
        </Typography>
      </div>
    </details>
  );
}

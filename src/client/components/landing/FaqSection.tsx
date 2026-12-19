import {
  AccordionGroup,
  AccordionItem,
  Typography,
  type AccordionItemData
} from "../ui/index.js";

const LANDING_FAQ_ITEMS: readonly AccordionItemData[] = [
  {
    id: "moments",
    question: "How does Virality pick the best stream moments?",
    answer:
      "Virality scans your stream transcript for strong hooks, pacing shifts, and self-contained highlights, then redirects you directly to your ready clips.",
    defaultOpen: true
  },
  {
    id: "captions",
    question: "Can I still edit captions or trim a clip later?",
    answer:
      "Yes. Clips arrive ready to play and download without clutter, and you can open Edit clip anytime to tweak captions, trim, or reframing."
  },
  {
    id: "export-format",
    question: "What format and resolution do clips export in?",
    answer:
      "Every clip exports as a ready-to-post 9:16 portrait MP4 with burned-in captions, up to clean 1080×1920 resolution on Pro and Agency."
  }
];

export function FaqSection() {
  return (
    <section id="faq" className="sv-section sv-section-low">
      <div className="sv-container">
        <div className="sv-split-grid">
          <div className="sv-col-4" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Typography as="h2" variant="headline-lg" tone="default">
              Questions, answered.
            </Typography>
            <Typography as="p" variant="body-md" tone="muted">
              Everything you need to know about turning long streams and VODs into vertical
              clips.
            </Typography>
          </div>

          <div className="sv-col-8">
            <AccordionGroup>
              {LANDING_FAQ_ITEMS.map((item) => (
                <AccordionItem
                  key={item.id}
                  question={item.question}
                  answer={item.answer}
                  defaultOpen={item.defaultOpen}
                  testId="landing-faq-item"
                />
              ))}
            </AccordionGroup>
          </div>
        </div>
      </div>
    </section>
  );
}

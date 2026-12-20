import { useRef, useState } from "react";
import { AppShell } from "../components/AppShell.js";
import { Card, Textarea } from "../components/shadcn/primitives.js";
import { SkeuoButton, Typography } from "../components/ui/index.js";
import { useAuth } from "../lib/auth-context.js";
import { Link } from "../lib/router.js";
import "./studio-help.css";

export type StudioHelpMode = "settings" | "shortcuts" | "help" | "report";

const PAGE_COPY = {
  settings: {
    title: "Settings",
    description: "Manage your workspace, account, and plan."
  },
  shortcuts: {
    title: "Shortcuts",
    description: "Use the keyboard to move around Virality and play while clips are processing."
  },
  help: {
    title: "Get Help",
    description: "Find your way from a source video to a clip you can export."
  },
  report: {
    title: "Report Issue",
    description: "Prepare an issue report you can copy and share. Nothing is sent automatically."
  }
} satisfies Record<StudioHelpMode, { title: string; description: string }>;

function IssueReport() {
  const [draft, setDraft] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  async function copyDraft() {
    if (!draft.trim()) return;
    try {
      await navigator.clipboard.writeText(draft.trim());
      setCopyStatus("Report copied.");
    } catch {
      fieldRef.current?.focus();
      fieldRef.current?.select();
      setCopyStatus("Could not copy automatically. The report is selected so you can copy it.");
    }
  }

  return (
    <Card className="sv-studio-support-panel sv-studio-report">
      <label className="sv-type-title-md" htmlFor="studio-issue-draft">Issue details</label>
      <p id="studio-issue-hint">Include where it happened, what you expected, and what happened instead. Leave out passwords and private video links.</p>
      <Textarea
        id="studio-issue-draft"
        ref={fieldRef}
        aria-describedby="studio-issue-hint"
        rows={6}
        value={draft}
        placeholder="For example: On the clip review page, I clicked Export. I expected an MP4, but…"
        onChange={(event) => {
          setDraft(event.target.value);
          setCopyStatus("");
        }}
      />
      <div className="sv-studio-report-actions">
        <SkeuoButton type="button" variant="lime" disabled={!draft.trim()} onClick={() => void copyDraft()}>
          Copy report
        </SkeuoButton>
        <span role="status">{copyStatus}</span>
      </div>
    </Card>
  );
}

export function StudioHelpPage({ mode }: { mode: StudioHelpMode }) {
  const { session } = useAuth();
  const { title, description } = PAGE_COPY[mode];

  return (
    <AppShell dashboard>
      <section className="sv-studio-support" aria-labelledby="studio-support-title">
        <div className="sv-studio-support-heading">
          <h1 id="studio-support-title" className="sv-type-headline-lg">{title}</h1>
          <Typography as="p" variant="body-lg" tone="muted">{description}</Typography>
        </div>

        {mode === "settings" && (
          <Card as="ul" className="sv-studio-support-panel sv-studio-support-links" role="list">
            <li><Link to="/dashboard/workspaces">Workspace settings</Link><p>Manage workspaces, presets, and connected accounts.</p></li>
            {session?.actor.isOwner && (
              <li><Link to="/dashboard/billing">Billing and plan</Link><p>Review your plan and available minutes.</p></li>
            )}
            <li><Link to="/privacy">Privacy policy</Link><p>Read how Virality handles your data.</p></li>
          </Card>
        )}

        {mode === "shortcuts" && (
          <Card as="dl" className="sv-studio-support-panel sv-studio-shortcuts">
            <div><dt>Move between controls</dt><dd><kbd>Tab</kbd></dd></div>
            <div><dt>Activate a focused link or button</dt><dd><kbd>Enter</kbd></dd></div>
            <div><dt>Close the mobile navigation menu</dt><dd><kbd>Esc</kbd></dd></div>
            <div><dt>Flap in the waiting game</dt><dd><kbd>Space</kbd><span>or</span><kbd>↑</kbd></dd></div>
          </Card>
        )}

        {mode === "help" && (
          <Card className="sv-studio-support-panel sv-studio-help">
            <ol>
              <li>Add an authorized podcast episode or stream recording from the dashboard.</li>
              <li>Set camera framing (One cam or Two cams), face following, optional seam banner, and captions together in Configure.</li>
              <li>Choose how many shorts to generate, review ranked moments, edit captions or per-clip framing, and export MP4s.</li>
            </ol>
            <Link to="/faq">Read the FAQ</Link>
          </Card>
        )}

        {mode === "report" && <IssueReport />}
      </section>
    </AppShell>
  );
}

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  MarketingNav,
  PageHeader,
  PublicIdentityMenu,
  resolvePublicIdentity,
  type PublicIdentityState
} from "../../src/client/components/layout/index.js";
import { MomentReviewCard } from "../../src/client/components/project-review/MomentReviewCard.js";
import { RENDER_STATUS_META } from "../../src/client/components/project-review/RenderedClipsSection.js";
import { SuspendedSeatScreen } from "../../src/client/components/SuspendedSeatScreen.js";
import { PublicStubPage } from "../../src/client/pages/PlaceholderPages.js";
import {
  Banner,
  Checkbox,
  DataTable,
  EmptyState,
  Field,
  Icon,
  Input,
  LoadingChassis,
  Modal,
  ProgressBar,
  RangeSlider,
  SegmentedTabs,
  Select,
  SkeuoBadge,
  SkeuoButton,
  StatusLed,
  SuspendedState,
  Switch,
  Textarea,
  type MaterialIconName
} from "../../src/client/components/ui/index.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("Skeuomorphic UI Kit — CSS contracts, icons, badges, LEDs, and buttons", () => {
  it("defines select/textarea resets, sr-only, focus-visible rules, and reduced-motion parity in skeuo-ui.css", () => {
    const css = readFileSync(resolve(REPO_ROOT, "src/client/styles/skeuo-ui.css"), "utf8");

    expect(css).toMatch(/\.sv-root\s+button,\s*[\s\S]*?\.sv-root\s+select,\s*[\s\S]*?\.sv-root\s+textarea/);
    expect(css).toMatch(/\.sv-root\s+\.sr-only|\.sv-sr-only/);
    expect(css).toMatch(/\.sv-accordion-summary:focus-visible/);
    expect(css).toMatch(/\.sv-footer-link:focus-visible/);
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  it("renders expanded studio Icon glyphs as aria-hidden SVGs", () => {
    const iconNames: MaterialIconName[] = [
      "menu",
      "close",
      "warning",
      "delete",
      "check_circle",
      "upload"
    ];
    const html = renderToStaticMarkup(
      h(
        "div",
        null,
        ...iconNames.map((name) => h(Icon, { key: name, name }))
      )
    );

    expect(html).toContain('aria-hidden="true"');
    expect(html.match(/<svg/g)?.length).toBe(6);
    expect(html.match(/<path/g)?.length).toBeGreaterThanOrEqual(6);
  });

  it("supports semantic SkeuoBadge tones and StatusLed tones", () => {
    const html = renderToStaticMarkup(
      h(
        "div",
        null,
        h(SkeuoBadge, { variant: "danger", children: "Expired" }),
        h(SkeuoBadge, { variant: "warning", children: "Pending" }),
        h(SkeuoBadge, { variant: "success", children: "Ready" }),
        h(SkeuoBadge, { variant: "info", children: "Info" }),
        h(StatusLed, { tone: "danger" }),
        h(StatusLed, { tone: "warning", pulse: true })
      )
    );

    expect(html).toContain("sv-badge-danger");
    expect(html).toContain("sv-badge-warning");
    expect(html).toContain("sv-badge-success");
    expect(html).toContain("sv-badge-info");
    expect(html).toContain("skeuo-led-danger");
    expect(html).toContain("skeuo-led-warning");
    expect(html).toContain("skeuo-led-pulse");
  });

  it("supports danger and sm variants on SkeuoButton", () => {
    const html = renderToStaticMarkup(
      h(SkeuoButton, {
        variant: "danger",
        size: "sm",
        children: "Delete clip"
      })
    );

    expect(html).toContain("sv-btn-danger");
    expect(html).toContain("sv-btn-sm");
    expect(html).toContain("Delete clip");
  });

  it("renders Field, Input, Textarea, and Select with recessed wells, labels, hints, and error states", () => {
    const html = renderToStaticMarkup(
      h(
        "div",
        null,
        h(Field, {
          htmlFor: "email-input",
          label: "Work email",
          hint: "Use your agency email",
          error: "Email is required",
          required: true,
          children: h(Input, {
            id: "email-input",
            type: "email",
            error: true,
            placeholder: "you@studio.com"
          })
        }),
        h(Field, {
          htmlFor: "notes-input",
          label: "Cadence note",
          children: h(Textarea, { id: "notes-input", rows: 3 })
        }),
        h(Field, {
          htmlFor: "ratio-select",
          label: "Aspect ratio",
          children: h(Select, {
            id: "ratio-select",
            defaultValue: "9:16",
            options: [
              { value: "9:16", label: "9:16 Vertical" },
              { value: "16:9", label: "16:9 Landscape" }
            ]
          })
        })
      )
    );

    expect(html).toContain('for="email-input"');
    expect(html).toContain("Work email");
    expect(html).toContain("Use your agency email");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Email is required");
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain("skeuo-well sv-input");
    expect(html).toContain("skeuo-well sv-textarea");
    expect(html).toContain("skeuo-well sv-select");
    expect(html).toContain("9:16 Vertical");
  });

  it("renders Checkbox, Switch, and RangeSlider with accessible semantics and focus-visible CSS", () => {
    const css = readFileSync(resolve(REPO_ROOT, "src/client/styles/skeuo-ui.css"), "utf8");
    expect(css).toMatch(/\.sv-input:focus-visible/);
    expect(css).toMatch(/\.sv-textarea:focus-visible/);
    expect(css).toMatch(/\.sv-select:focus-visible/);
    expect(css).toMatch(/\.sv-checkbox-input:focus-visible/);
    expect(css).toMatch(/\.sv-switch-input:focus-visible/);
    expect(css).toMatch(/\.sv-slider-input:focus-visible/);

    const html = renderToStaticMarkup(
      h(
        "div",
        null,
        h(Checkbox, { id: "cb-agree", label: "Keep published posts untouched", defaultChecked: true }),
        h(Switch, { id: "sw-hook", label: "Auto Hook", description: "Strongest opener first", defaultChecked: true }),
        h(RangeSlider, { id: "sl-split", label: "Split ratio", min: 20, max: 80, defaultValue: 50, valueLabel: "50%" })
      )
    );

    expect(html).toContain('type="checkbox"');
    expect(html).toContain('role="switch"');
    expect(html).toContain('type="range"');
    expect(html).toContain("Keep published posts untouched");
    expect(html).toContain("Auto Hook");
    expect(html).toContain("Split ratio");
    expect(html).toContain("50%");
  });

  it("renders Modal with dialog semantics, hardware screws, close control, and closed null state", () => {
    const closedHtml = renderToStaticMarkup(
      h(Modal, { open: false, onClose: () => {}, title: "Hidden", children: "Body" })
    );
    expect(closedHtml).toBe("");

    const openHtml = renderToStaticMarkup(
      h(Modal, {
        open: true,
        onClose: () => {},
        eyebrow: "Confirm deletion",
        title: "Delete clip?",
        closeButtonTestId: "custom-close-btn",
        closeButtonLabel: "Dismiss",
        testId: "test-modal",
        footer: h(SkeuoButton, { variant: "danger", children: "Confirm" }),
        children: "Published social posts remain untouched."
      })
    );

    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('aria-modal="true"');
    expect(openHtml).toContain('data-testid="test-modal"');
    expect(openHtml).toContain('data-testid="custom-close-btn"');
    expect(openHtml).toContain("Dismiss");
    expect(openHtml).toContain("skeuo-screw");
    expect(openHtml).toContain("Delete clip?");
    expect(openHtml).toContain("Published social posts remain untouched.");
    expect(openHtml).toContain("Confirm");
  });

  it("renders Banner tones, SegmentedTabs, ProgressBar, DataTable, EmptyState, LoadingChassis, and SuspendedState", () => {
    const bannerHtml = renderToStaticMarkup(
      h(
        "div",
        null,
        h(Banner, { tone: "danger", title: "Source unavailable", children: "This video is private." }),
        h(Banner, { tone: "success", title: "Saved", children: "Configuration updated." })
      )
    );
    expect(bannerHtml).toContain('role="alert"');
    expect(bannerHtml).toContain('role="status"');
    expect(bannerHtml).toContain("sv-banner-danger");
    expect(bannerHtml).toContain("sv-banner-success");

    const tabsHtml = renderToStaticMarkup(
      h(SegmentedTabs, {
        ariaLabel: "Billing interval",
        value: "annual",
        onChange: () => {},
        items: [
          { value: "monthly", label: "Monthly" },
          { value: "annual", label: "Annual (20% off)" }
        ]
      })
    );
    expect(tabsHtml).toContain('role="tablist"');
    expect(tabsHtml).toContain('role="tab"');
    expect(tabsHtml).toContain('aria-selected="true"');
    expect(tabsHtml).toContain("skeuo-pill-tab-active");

    const progressHtml = renderToStaticMarkup(
      h(ProgressBar, { value: 65, max: 100, label: "Minutes used", valueText: "65 / 100 min" })
    );
    expect(progressHtml).toContain('role="progressbar"');
    expect(progressHtml).toContain('aria-valuenow="65"');
    expect(progressHtml).toContain("width:65%");
    expect(progressHtml).toContain("sv-tabular");

    const tableHtml = renderToStaticMarkup(
      h(DataTable<{ id: string; action: string; delta: number }>, {
        rows: [{ id: "1", action: "Job debit", delta: -12 }],
        getRowKey: (row) => row.id,
        columns: [
          { key: "action", header: "Event", cell: (row) => row.action },
          { key: "delta", header: "Minutes", align: "right", numeric: true, cell: (row) => `${row.delta}` }
        ]
      })
    );
    expect(tableHtml).toContain("sv-table-wrap");
    expect(tableHtml).toContain("<table");
    expect(tableHtml).toContain("Job debit");
    expect(tableHtml).toContain("-12");

    const statesHtml = renderToStaticMarkup(
      h(
        "div",
        null,
        h(EmptyState, { title: "No clips yet", description: "Paste a YouTube link to begin." }),
        h(LoadingChassis, { label: "Loading workspace..." }),
        h(SuspendedState, {
          title: "Seat suspended",
          message: "Your seat has been suspended by the Account Owner.",
          testId: "seat-suspended-screen"
        })
      )
    );
    expect(statesHtml).toContain("No clips yet");
    expect(statesHtml).toContain("Loading workspace...");
    expect(statesHtml).toContain("skeuo-led-pulse");
    expect(statesHtml).toContain('data-testid="seat-suspended-screen"');
    expect(statesHtml).toContain("Seat suspended");

    const suspendedScreenDefaultHtml = renderToStaticMarkup(
      h(SuspendedSeatScreen, { onSignOut: () => {} })
    );
    expect(suspendedScreenDefaultHtml).toContain("sv-auth-stage-md");
    expect(suspendedScreenDefaultHtml).toContain('data-testid="seat-suspended-screen"');
    expect(suspendedScreenDefaultHtml).toContain("Member Seat suspended");
    expect(suspendedScreenDefaultHtml).toContain(
      "Your Member Seat is currently suspended. Ask the Account Owner to reactivate Agency Seats."
    );
    expect(suspendedScreenDefaultHtml).toContain("Sign out");

    const suspendedScreenCustomHtml = renderToStaticMarkup(
      h(SuspendedSeatScreen, {
        description: "Seat suspended by owner.",
        onSignOut: () => {}
      })
    );
    expect(suspendedScreenCustomHtml).toContain("Seat suspended by owner.");
  });

  it("renders MarketingNav with mobile toggle button and PageHeader layout primitive", () => {
    const css = readFileSync(resolve(REPO_ROOT, "src/client/styles/skeuo-ui.css"), "utf8");
    expect(css).toMatch(/\.sv-nav-toggle/);
    expect(css).toMatch(/\.sv-nav-toggle:focus-visible/);
    expect(css).toMatch(/\.sv-mobile-drawer/);

    const navHtml = renderToStaticMarkup(
      h(MarketingNav, {
        links: [
          { label: "Pricing", href: "/pricing" },
          { label: "FAQ", href: "/faq" }
        ],
        signInLink: { label: "Sign in", href: "/login" },
        primaryCta: { label: "Generate video", href: "/signup" }
      })
    );
    expect(navHtml).toContain("sv-nav-toggle");
    expect(navHtml).toContain('aria-expanded="false"');
    expect(navHtml).toContain("Pricing");

    const pageHeaderHtml = renderToStaticMarkup(
      h(PageHeader, {
        eyebrow: "Workspace Studio",
        title: "Billing & Minutes",
        description: "Manage your monthly balance and team seats."
      })
    );
    expect(pageHeaderHtml).toContain("sv-page-header");
    expect(pageHeaderHtml).toContain("Workspace Studio");
    expect(pageHeaderHtml).toContain("Billing &amp; Minutes");
  });

  it("removes legacy flat stylesheets and dead components while preserving global dark surface and focus rules", () => {
    expect(existsSync(resolve(REPO_ROOT, "src/client/styles/tokens.css"))).toBe(false);
    expect(existsSync(resolve(REPO_ROOT, "src/client/styles/app.css"))).toBe(false);
    expect(existsSync(resolve(REPO_ROOT, "src/client/components/InteractiveDemoSlot.tsx"))).toBe(false);
    expect(existsSync(resolve(REPO_ROOT, "src/client/components/BrandMark.tsx"))).toBe(false);

    const mainTsx = readFileSync(resolve(REPO_ROOT, "src/client/main.tsx"), "utf8");
    expect(mainTsx).not.toContain("./styles/tokens.css");
    expect(mainTsx).not.toContain("./styles/app.css");
    expect(mainTsx).toContain("skeuo-tokens.css");
    expect(mainTsx).toContain("skeuo-ui.css");

    const indexHtml = readFileSync(resolve(REPO_ROOT, "index.html"), "utf8");
    expect(indexHtml).toContain('content="#070707"');
    expect(indexHtml).not.toContain("#0b0d0a");

    const tokensCss = readFileSync(resolve(REPO_ROOT, "src/client/styles/skeuo-tokens.css"), "utf8");
    expect(tokensCss).toMatch(/color-scheme:\s*dark/);

    const skeuoCss = readFileSync(resolve(REPO_ROOT, "src/client/styles/skeuo-ui.css"), "utf8");
    expect(skeuoCss).toMatch(/html,\s*body\s*\{[\s\S]*background-color:\s*var\(--sv-dark-surface\)/);
    expect(skeuoCss).toMatch(/html,\s*body\s*\{[\s\S]*-webkit-font-smoothing:\s*antialiased/);
    expect(skeuoCss).toMatch(/(^|\n):focus-visible\s*\{/m);
    expect(skeuoCss).toMatch(/scroll-behavior:\s*auto\s*!important/);

    const youtubeForm = readFileSync(
      resolve(REPO_ROOT, "src/client/components/YouTubeLinkForm.tsx"),
      "utf8"
    );
    expect(youtubeForm).not.toContain("youtube-entry-block");
    expect(youtubeForm).not.toContain("hero-form");
  });

  it("consolidates shared component CSS in skeuo-ui.css without upward component->page CSS imports", () => {
    const skeuoCss = readFileSync(resolve(REPO_ROOT, "src/client/styles/skeuo-ui.css"), "utf8");
    expect(skeuoCss).toMatch(/\.sv-modal-title\s*\{/);
    expect(skeuoCss).toMatch(/\.look-split-pane/);
    expect(skeuoCss).toMatch(/\.sv-pricing-card\s*\{/);
    expect(skeuoCss).toMatch(/\.sv-segmented\s*\{/);
    expect(skeuoCss).toMatch(/\.sv-not-found-card/);

    const componentsDir = resolve(REPO_ROOT, "src/client/components");
    const componentFiles = readdirSync(componentsDir).filter((f) => f.endsWith(".tsx"));
    for (const file of componentFiles) {
      const src = readFileSync(resolve(componentsDir, file), "utf8");
      expect(src, `${file} must not import ../pages/*.css`).not.toMatch(/\.\.\/pages\/.*\.css/);
    }

    const notFoundHtml = renderToStaticMarkup(
      h(PublicStubPage, {
        title: "Page not found",
        description: "The requested route does not exist."
      })
    );
    expect(notFoundHtml).toContain("sv-not-found-card");
    expect(notFoundHtml).not.toContain("sv-suspended-card");

    expect(RENDER_STATUS_META.queued).toMatchObject({
      progressPct: 15,
      badgeVariant: "neutral",
      ledTone: "muted",
      label: "Queued",
      pulse: true
    });
    expect(RENDER_STATUS_META.rendering).toMatchObject({
      progressPct: 55,
      badgeVariant: "info",
      ledTone: "info",
      label: "Rendering...",
      pulse: true
    });
    expect(RENDER_STATUS_META.ready).toMatchObject({
      progressPct: 100,
      badgeVariant: "lime",
      ledTone: "lime",
      label: "Ready",
      pulse: false
    });
    expect(RENDER_STATUS_META.failed).toMatchObject({
      progressPct: 100,
      badgeVariant: "danger",
      ledTone: "danger",
      label: "Failed",
      pulse: false
    });

    const momentCardHtml = renderToStaticMarkup(
      h(MomentReviewCard, {
        moment: {
          id: "m1",
          projectId: "p1",
          jobId: "j1",
          rankOrder: 1,
          startSec: 12,
          endSec: 44,
          predictedLengthSec: 32,
          overallScore: 91,
          strengthLabel: "strong",
          subScores: {
            hook: 95,
            retention: 90,
            emotion: 88,
            clarity: 92,
            trendRelevance: 86
          },
          summary: "Cold open hook",
          oneLineReason: "Strong opening question.",
          transcriptExcerpt: "Did you know...",
          selected: true,
          isWeakerCandidate: false,
          autoFixed: true,
          fixConfidence: "high",
          fixNote: null,
          suggestedStartSec: null,
          suggestedEndSec: null,
          weakTraitWarning: null
        },
        isActive: true,
        isBreakdownOpen: true,
        scoringNote: "Weighted toward hook and retention.",
        onToggleSelect: () => {},
        onSelectActive: () => {},
        onToggleBreakdown: () => {},
        onAcceptSuggestedFix: () => {}
      })
    );
    expect(momentCardHtml).toContain('data-testid="moment-card-1"');
    expect(momentCardHtml).toContain("Viral Potential 91");
    expect(momentCardHtml).toContain('data-testid="score-breakdown-m1"');
  });

  it("renders person Icon and PublicIdentityMenu with Owner Billing gating and ARIA menu semantics", () => {
    const css = readFileSync(resolve(REPO_ROOT, "src/client/styles/skeuo-ui.css"), "utf8");
    expect(css).toMatch(/\.sv-identity-trigger/);
    expect(css).toMatch(/\.sv-identity-trigger:focus-visible/);
    expect(css).toMatch(/\.sv-identity-dropdown/);
    expect(css).toMatch(/\.sv-identity-menu-item/);
    expect(css).toMatch(/\.sv-identity-divider/);

    const personIconHtml = renderToStaticMarkup(h(Icon, { name: "person", size: 18 }));
    expect(personIconHtml).toContain('aria-hidden="true"');
    expect(personIconHtml).toContain("<path");

    const closedIdentity: PublicIdentityState = {
      kind: "active",
      actor: {
        type: "owner",
        userId: "u1",
        seatId: null,
        email: "owner@example.com",
        name: "Owner",
        isOwner: true
      }
    };
    const closedHtml = renderToStaticMarkup(
      h(PublicIdentityMenu, {
        identity: closedIdentity,
        defaultOpen: false,
        onSignOut: async () => {}
      })
    );
    expect(closedHtml).toContain('aria-haspopup="menu"');
    expect(closedHtml).toContain('aria-expanded="false"');
    expect(closedHtml).not.toContain('role="menu"');

    const ownerOpenHtml = renderToStaticMarkup(
      h(PublicIdentityMenu, {
        identity: {
          kind: "active",
          actor: {
            type: "owner",
            userId: "u1",
            seatId: null,
            email: "very.long.account.owner.email@example.com",
            name: "Owner",
            isOwner: true
          }
        },
        defaultOpen: true,
        onSignOut: async () => {}
      })
    );
    expect(ownerOpenHtml).toContain('aria-expanded="true"');
    expect(ownerOpenHtml).toContain('role="menu"');
    expect(ownerOpenHtml).toContain('title="very.long.account.owner.email@example.com"');
    expect(ownerOpenHtml).toContain('href="/dashboard"');
    expect(ownerOpenHtml).toContain("Dashboard");
    expect(ownerOpenHtml).toContain('href="/dashboard/workspaces"');
    expect(ownerOpenHtml).toContain("Workspaces");
    expect(ownerOpenHtml).toContain('href="/dashboard/board"');
    expect(ownerOpenHtml).toContain("Approval Board");
    expect(ownerOpenHtml).toContain('href="/dashboard/billing"');
    expect(ownerOpenHtml).toContain("Billing");
    expect(ownerOpenHtml).toContain('role="separator"');
    expect(ownerOpenHtml).toContain('role="menuitem"');
    expect(ownerOpenHtml).toContain("Sign out");

    const memberOpenHtml = renderToStaticMarkup(
      h(PublicIdentityMenu, {
        identity: {
          kind: "active",
          actor: {
            type: "member",
            userId: "u1",
            seatId: "s1",
            email: "member@example.com",
            name: "Member",
            isOwner: false
          }
        },
        defaultOpen: true,
        onSignOut: async () => {}
      })
    );
    expect(memberOpenHtml).toContain("Dashboard");
    expect(memberOpenHtml).toContain("Workspaces");
    expect(memberOpenHtml).toContain("Approval Board");
    expect(memberOpenHtml).toContain("Sign out");
    expect(memberOpenHtml).not.toContain("Billing");
    expect(memberOpenHtml).not.toContain("/dashboard/billing");

    const suspendedOpenHtml = renderToStaticMarkup(
      h(PublicIdentityMenu, {
        identity: {
          kind: "suspended",
          email: "suspended.member@example.com"
        },
        defaultOpen: true,
        onSignOut: async () => {}
      })
    );
    expect(suspendedOpenHtml).toContain('role="menu"');
    expect(suspendedOpenHtml).toContain('title="suspended.member@example.com"');
    expect(suspendedOpenHtml).toContain("suspended.member@example.com");
    expect(suspendedOpenHtml).toContain('href="/dashboard"');
    expect(suspendedOpenHtml).toContain("View seat status");
    expect(suspendedOpenHtml).toContain('role="separator"');
    expect(suspendedOpenHtml).toContain("Sign out");
    expect(suspendedOpenHtml).not.toContain("Dashboard");
    expect(suspendedOpenHtml).not.toContain("Workspaces");
    expect(suspendedOpenHtml).not.toContain("Approval Board");
    expect(suspendedOpenHtml).not.toContain("Billing");
    expect(suspendedOpenHtml).not.toContain("/dashboard/workspaces");
    expect(suspendedOpenHtml).not.toContain("/dashboard/board");
    expect(suspendedOpenHtml).not.toContain("/dashboard/billing");

    const suspendedNullEmailHtml = renderToStaticMarkup(
      h(PublicIdentityMenu, {
        identity: {
          kind: "suspended",
          email: null
        },
        defaultOpen: true,
        onSignOut: async () => {}
      })
    );
    expect(suspendedNullEmailHtml).toContain('title="Suspended Seat"');
    expect(suspendedNullEmailHtml).toContain(">Suspended Seat<");
    expect(suspendedNullEmailHtml).toContain("View seat status");
    expect(suspendedNullEmailHtml).toContain("Sign out");

    const suspendedEmptyEmailHtml = renderToStaticMarkup(
      h(PublicIdentityMenu, {
        identity: {
          kind: "suspended",
          email: "   "
        },
        defaultOpen: true,
        onSignOut: async () => {}
      })
    );
    expect(suspendedEmptyEmailHtml).toContain('title="Suspended Seat"');
    expect(suspendedEmptyEmailHtml).toContain(">Suspended Seat<");
  });

  it("resolvePublicIdentity resolves active, suspended (with null or string email), loading, and signed-out states", () => {
    const memberActor = {
      type: "member" as const,
      userId: "u1",
      seatId: "s1",
      email: "member@example.com",
      name: "Member",
      isOwner: false as const
    };

    expect(resolvePublicIdentity(null)).toBeNull();
    expect(
      resolvePublicIdentity({
        loading: true,
        actor: memberActor,
        identityEmail: memberActor.email,
        suspendedError: "Seat suspended"
      })
    ).toBeNull();
    expect(
      resolvePublicIdentity({
        loading: false,
        actor: null,
        identityEmail: null,
        suspendedError: null
      })
    ).toBeNull();
    expect(
      resolvePublicIdentity({
        loading: false,
        actor: memberActor,
        identityEmail: memberActor.email,
        suspendedError: null
      })
    ).toEqual({ kind: "active", actor: memberActor });
    expect(
      resolvePublicIdentity({
        loading: false,
        actor: null,
        identityEmail: null,
        suspendedError: "Your seat is suspended."
      })
    ).toEqual({ kind: "suspended", email: null });
    expect(
      resolvePublicIdentity({
        loading: false,
        actor: null,
        identityEmail: "suspended@example.com",
        suspendedError: "Your seat is suspended."
      })
    ).toEqual({ kind: "suspended", email: "suspended@example.com" });
  });
});

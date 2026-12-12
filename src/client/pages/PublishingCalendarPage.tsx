import { useEffect, useMemo, useState } from "react";
import type { BoardResponseDto } from "../../shared/types.js";
import { AppShell } from "../components/AppShell.js";
import { ContextualPaywall } from "../components/ContextualPaywall.js";
import { PublishClipModal } from "../components/PublishClipModal.js";
import { Button, Card } from "../components/shadcn/primitives.js";
import { PageHeader } from "../components/layout/index.js";
import { Icon, Modal, SkeuoButton } from "../components/ui/index.js";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth-context.js";
import { useProviderAvailability } from "../lib/provider-availability.js";
import { calendarDay, calendarGrid, calendarMonth, calendarPosts, calendarTimezone, dayFormatter, stepMonth, type CalendarPost } from "../lib/publishing-calendar.js";
import { Link } from "../lib/router.js";
import "./publishing-calendar.css";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_FORMAT = new Intl.DateTimeFormat("en", { timeZone: "UTC", month: "long", year: "numeric" });
const DAY_LABEL = new Intl.DateTimeFormat("en", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" });
const STATUS_LABEL = { draft: "Draft", scheduled: "Scheduled", published: "Published", failed: "Failed" };

export function PublishingCalendarPage() {
  const { session } = useAuth();
  const workspace = session?.activeWorkspace;
  if (!workspace) return null;
  return <CalendarWorkspace key={workspace.id} workspaceId={workspace.id} workspaceName={workspace.name}
    timezone={calendarTimezone(workspace.postingSchedule?.timezone)} canPost={session.user.plan !== "free_trial"} />;
}

function CalendarWorkspace({ workspaceId, workspaceName, timezone, canPost }: {
  workspaceId: string; workspaceName: string; timezone: string; canPost: boolean;
}) {
  const dayFormat = useMemo(() => dayFormatter(timezone), [timezone]);
  const timeFormat = useMemo(() => new Intl.DateTimeFormat("en", { timeZone: timezone, hour: "numeric", minute: "2-digit" }), [timezone]);
  const today = calendarDay(new Date(), dayFormat);
  const [month, setMonth] = useState(() => calendarMonth(today));
  const [calendarData, setCalendarData] = useState<BoardResponseDto | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [clipId, setClipId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const providers = useProviderAvailability();
  const canPublish = providers?.socialPublishing === true;

  useEffect(() => {
    let current = true;
    setLoadFailed(false);
    void api.getBoard({ workspaceId }).then((board) => {
      if (current) setCalendarData(board);
    }).catch(() => {
      if (current) setLoadFailed(true);
    });
    return () => { current = false; };
  }, [workspaceId, revision]);

  const monthKey = month.toISOString().slice(0, 7);
  const monthLabel = MONTH_FORMAT.format(month);
  const monthPosts = useMemo(() => calendarPosts(calendarData?.clips ?? [], dayFormat)
    .filter((post) => post.day.startsWith(monthKey)), [calendarData, dayFormat, monthKey]);
  const postsByDay = new Map<string, CalendarPost[]>();
  for (const post of monthPosts) {
    const entries = postsByDay.get(post.day);
    if (entries) entries.push(post);
    else postsByDay.set(post.day, [post]);
  }
  const availableClips = calendarData?.clips.filter((clip) => clip.renderStatus === "ready" && !clip.isExpired) ?? [];

  const renderPost = ({ clip, job, time }: CalendarPost) => (
    <Link className="sv-calendar-post" to={`/dashboard/projects/${clip.projectId}`} key={job.id} data-state={job.status}>
      <span className="sv-calendar-post-title">{job.title}</span>
      <span>{timeFormat.format(time)} · {job.platform === "youtube" ? "YouTube" : "Instagram"}</span>
      <span className="sv-calendar-post-status">{STATUS_LABEL[job.status]}</span>
    </Link>
  );

  return (
    <AppShell dashboard>
      <section className="sv-publishing-calendar">
        <PageHeader eyebrow="Publishing" title="Calendar" description="See what’s scheduled and what’s already live."
          actions={<>
            <SkeuoButton variant="tab" to="/dashboard/configure?source=upload"><Icon name="upload" size={16} /> Upload local video</SkeuoButton>
            <SkeuoButton variant="lime" disabled={!canPublish} onClick={() => canPost ? setPickerOpen(true) : setPaywallOpen(true)}>
              <Icon name="add" size={17} /> Schedule post
            </SkeuoButton>
          </>} />
        {providers && !canPublish ? <p role="status" className="sv-calendar-note">Social scheduling is unavailable. You can still view calendar history.</p> : null}
        {notice ? <p role="status" className="sv-calendar-note">{notice}</p> : null}
        <Card as="section" className="sv-calendar-panel" aria-label={`Publishing calendar for ${workspaceName}`}>
          <header className="sv-calendar-toolbar">
            <Button className="sv-calendar-nav sv-calendar-today" type="button" onClick={() => setMonth(calendarMonth(today))}>Today</Button>
            <div className="sv-calendar-month">
              <Button className="sv-calendar-nav sv-calendar-prev" type="button" aria-label="Previous month" onClick={() => setMonth(stepMonth(month, -1))}>
                <Icon name="chevron_right" size={18} />
              </Button>
              <h2 aria-live="polite">{monthLabel}</h2>
              <Button className="sv-calendar-nav" type="button" aria-label="Next month" onClick={() => setMonth(stepMonth(month, 1))}>
                <Icon name="chevron_right" size={18} />
              </Button>
            </div>
            <div className="sv-calendar-timezone"><Icon name="schedule" size={15} /> {timezone.replaceAll("_", " ")}</div>
          </header>
          <div className="sv-calendar-grid">
            {DAYS.map((day) => <div className="sv-calendar-weekday" key={day}><abbr title={day}>{day.slice(0, 3)}</abbr></div>)}
            {calendarGrid(month).map(({ day, number, inMonth }) => {
              const posts = postsByDay.get(day) ?? [];
              return (
                <div key={day} className="sv-calendar-day" data-outside={!inMonth} data-today={day === today}>
                  <time dateTime={day} aria-current={day === today ? "date" : undefined}>{number}</time>
                  {posts.length ? <span className="sv-calendar-day-indicator" aria-label={`${posts.length} posts`}>{posts.length}</span> : null}
                  <div className="sv-calendar-day-posts">{posts.map(renderPost)}</div>
                </div>
              );
            })}
          </div>
          {loadFailed ? <div className="sv-calendar-note" role="alert">Calendar posts couldn’t load.{" "}
            <Button type="button" onClick={() => setRevision((value) => value + 1)}>Try again</Button></div>
          : !calendarData ? <p className="sv-calendar-note" role="status">Loading posts…</p>
          : !monthPosts.length ? <p className="sv-calendar-note">No posts this month. Scheduled and published clips will appear here.</p>
          : <section className="sv-calendar-agenda" aria-label="Posts this month">
              <h3>Posts this month <span>{monthPosts.length}</span></h3>
              {[...postsByDay].map(([day, posts]) => (
                <div className="sv-calendar-agenda-day" key={day}>
                  <time dateTime={day}>{DAY_LABEL.format(new Date(`${day}T00:00:00Z`))}</time>
                  <div>{posts.map(renderPost)}</div>
                </div>
              ))}
            </section>}
        </Card>
      </section>
      <Modal open={pickerOpen} onClose={() => setPickerOpen(false)} title="Choose a clip to schedule" size="sm">
        <div className="sv-calendar-picker">
          {loadFailed ? <p>Unable to load clips. Try again from the calendar.</p>
          : !calendarData ? <p role="status">Loading clips…</p>
          : !availableClips.length ? <><p>No rendered clips are ready in this workspace yet.</p>
            <SkeuoButton to="/dashboard/library" variant="tab">Open clip library</SkeuoButton></>
          : availableClips.map((clip) => <Button key={clip.id} type="button" onClick={() => {
              setPickerOpen(false);
              setClipId(clip.id);
            }}><span>{clip.title}</span><span>{clip.projectTitle}</span></Button>)}
        </div>
      </Modal>
      {paywallOpen ? <ContextualPaywall feature="post" onClose={() => setPaywallOpen(false)} /> : null}
      <PublishClipModal clipId={clipId} initialMode="schedule" onClose={() => setClipId(null)} onPublished={(result) => {
        setClipId(null);
        const stamp = result.publishJobs[0]?.scheduledFor ?? result.publishJobs[0]?.publishedAt;
        if (stamp) setMonth(calendarMonth(calendarDay(new Date(stamp), dayFormat)));
        setRevision((value) => value + 1);
        setNotice(result.mode === "schedule" ? "Post scheduled." : "Post published.");
      }} />
    </AppShell>
  );
}

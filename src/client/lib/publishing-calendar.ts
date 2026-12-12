import type { BoardClipDto, PublishJobDto } from "../../shared/types.js";

export interface CalendarPost {
  job: PublishJobDto;
  clip: BoardClipDto;
  time: Date;
  day: string;
}

export function calendarTimezone(preference?: string | null): string {
  const timezone = preference?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return timezone;
  } catch {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  }
}

export function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
}

export function calendarDay(date: Date, formatter: Intl.DateTimeFormat): string {
  const parts = formatter.formatToParts(date);
  return ["year", "month", "day"].map((type) => parts.find((part) => part.type === type)?.value).join("-");
}

export function calendarPosts(clips: BoardClipDto[], formatter: Intl.DateTimeFormat): CalendarPost[] {
  return clips.flatMap((clip) => clip.publishJobs.flatMap((job) => {
    if (job.status === "draft") return [];
    const stamp = job.status === "published" ? job.publishedAt ?? job.scheduledFor : job.scheduledFor;
    if (!stamp) return [];
    const time = new Date(stamp);
    if (!Number.isFinite(time.getTime())) return [];
    return [{ clip, job, time, day: calendarDay(time, formatter) }];
  })).sort((a, b) => a.time.getTime() - b.time.getTime());
}

export function calendarMonth(day: string): Date {
  return new Date(`${day.slice(0, 7)}-01T00:00:00.000Z`);
}

export function stepMonth(month: Date, amount: number): Date {
  return new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + amount, 1));
}

export function calendarGrid(month: Date): Array<{ day: string; number: number; inMonth: boolean }> {
  const first = month.getUTCDay();
  const last = new Date(stepMonth(month, 1).getTime() - 86_400_000).getUTCDate();
  return Array.from({ length: Math.ceil((first + last) / 7) * 7 }, (_, index) => {
    const date = new Date(month.getTime() + (index - first) * 86_400_000);
    return { day: date.toISOString().slice(0, 10), number: date.getUTCDate(), inMonth: date.getUTCMonth() === month.getUTCMonth() };
  });
}

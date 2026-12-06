import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AppDatabase } from "../db/database.js";
import type { Clock } from "../adapters/ports.js";
import {
  ALL_ANALYTICS_EVENT_NAMES,
  type AnalyticsEventDto,
  type AnalyticsEventsResponseDto,
  type TrackedAnalyticsEventName
} from "../../shared/types.js";

const VALID_EVENTS: ReadonlySet<string> = new Set(ALL_ANALYTICS_EVENT_NAMES);

const analyticsRowSchema = z.object({
  id: z.string(),
  user_id: z.string().nullable(),
  workspace_id: z.string().nullable(),
  project_id: z.string().nullable(),
  event_name: z.enum(ALL_ANALYTICS_EVENT_NAMES),
  properties_json: z.string(),
  created_at: z.string()
});

function parseProperties(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed JSON and fall back to empty object
  }
  return {};
}

export interface TrackEventInput {
  userId?: string | null;
  workspaceId?: string | null;
  projectId?: string | null;
  eventName: TrackedAnalyticsEventName;
  properties?: Record<string, unknown>;
}

export interface ListEventsFilter {
  userId: string;
  projectId?: string;
  eventName?: TrackedAnalyticsEventName;
}

export class AnalyticsService {
  private readonly db: AppDatabase;
  private readonly clock: Clock;

  constructor(db: AppDatabase, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  track(input: TrackEventInput): void {
    if (!VALID_EVENTS.has(input.eventName)) {
      throw new Error(`Invalid analytics event name: ${input.eventName}`);
    }

    const stmt = this.db.prepare(
      `INSERT INTO analytics_events (id, user_id, workspace_id, project_id, event_name, properties_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    stmt.run(
      randomUUID(),
      input.userId ?? null,
      input.workspaceId ?? null,
      input.projectId ?? null,
      input.eventName,
      JSON.stringify(input.properties ?? {}),
      this.clock.now().toISOString()
    );
  }

  /**
   * Attributes an anonymous `landing_video_pasted` event to a newly verified user
   * when they complete signup with that pending YouTube source.
   */
  attributeLandingPaste(input: {
    userId: string;
    workspaceId: string;
    videoId?: string | null;
  }): boolean {
    const row = input.videoId
      ? (this.db
          .prepare(
            `SELECT id FROM analytics_events
             WHERE event_name = 'landing_video_pasted'
               AND user_id IS NULL
               AND json_extract(properties_json, '$.videoId') = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT 1`
          )
          .get(input.videoId) as { id: string } | undefined)
      : (this.db
          .prepare(
            `SELECT id FROM analytics_events
             WHERE event_name = 'landing_video_pasted'
               AND user_id IS NULL
             ORDER BY created_at DESC, rowid DESC
             LIMIT 1`
          )
          .get() as { id: string } | undefined);

    if (!row) {
      return false;
    }

    const result = this.db
      .prepare(
        `UPDATE analytics_events
         SET user_id = ?, workspace_id = COALESCE(workspace_id, ?)
         WHERE id = ? AND user_id IS NULL`
      )
      .run(input.userId, input.workspaceId, row.id);
    return result.changes > 0;
  }

  listEventsForUser(filter: ListEventsFilter): AnalyticsEventsResponseDto {
    const clauses: string[] = [`user_id = ?`];
    const params: Array<string> = [filter.userId];

    if (filter.projectId) {
      clauses.push(`project_id = ?`);
      params.push(filter.projectId);
    }
    if (filter.eventName) {
      clauses.push(`event_name = ?`);
      params.push(filter.eventName);
    }

    const rows = this.db
      .prepare(
        `SELECT id, user_id, workspace_id, project_id, event_name, properties_json, created_at
         FROM analytics_events
         WHERE ${clauses.join(" AND ")}
         ORDER BY created_at ASC, rowid ASC`
      )
      .all(...params);

    const events: AnalyticsEventDto[] = rows.map((raw) => {
      const parsed = analyticsRowSchema.parse(raw);
      return {
        id: parsed.id,
        userId: parsed.user_id,
        workspaceId: parsed.workspace_id,
        projectId: parsed.project_id,
        eventName: parsed.event_name,
        properties: parseProperties(parsed.properties_json),
        createdAt: parsed.created_at
      };
    });

    const countsByEvent = Object.fromEntries(
      ALL_ANALYTICS_EVENT_NAMES.map((name) => [name, 0])
    ) as Record<TrackedAnalyticsEventName, number>;

    for (const evt of events) {
      countsByEvent[evt.eventName] += 1;
    }

    return {
      events,
      summary: {
        totalCount: events.length,
        countsByEvent,
        firstStrongMomentSeen: countsByEvent.first_strong_moment_seen > 0,
        trialClipDownloaded: countsByEvent.trial_clip_downloaded > 0
      }
    };
  }
}

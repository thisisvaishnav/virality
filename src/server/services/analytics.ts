import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  isUuid,
  pgTimestampSchema,
  requirePg,
  toPgJsonValue,
  type PgQueryable,
  type PgSql
} from "../db/pg-client.js";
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
  account_id: z.string().nullable(),
  workspace_id: z.string().nullable(),
  project_id: z.string().nullable(),
  event_name: z.enum(ALL_ANALYTICS_EVENT_NAMES),
  properties: z.unknown(),
  created_at: pgTimestampSchema
});

function parseProperties(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore malformed JSON and fall back to empty object
    }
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
  private readonly pg: PgSql | null;
  private readonly clock: Clock;

  constructor(pg: PgSql | null, clock: Clock) {
    this.pg = pg;
    this.clock = clock;
  }

  async track(
    input: TrackEventInput,
    queryable?: PgQueryable
  ): Promise<void> {
    if (!VALID_EVENTS.has(input.eventName)) {
      throw new Error(`Invalid analytics event name: ${input.eventName}`);
    }

    const q = queryable ?? requirePg(this.pg);
    const accountId = input.userId && isUuid(input.userId) ? input.userId : null;
    const workspaceId =
      input.workspaceId && isUuid(input.workspaceId) ? input.workspaceId : null;
    const projectId =
      input.projectId && isUuid(input.projectId) ? input.projectId : null;
    const nowIso = this.clock.now().toISOString();

    await q`
      INSERT INTO analytics_events (
        id, account_id, workspace_id, project_id, event_name, properties, created_at
      ) VALUES (
        ${randomUUID()},
        ${accountId},
        ${workspaceId},
        ${projectId},
        ${input.eventName},
        ${q.json(toPgJsonValue(input.properties ?? {}))},
        ${nowIso}
      )
    `;
  }

  /**
   * Attributes an anonymous `landing_video_pasted` event to a newly verified owner
   * when they complete bootstrap with that pending YouTube source.
   */
  async attributeLandingPaste(
    input: {
      userId: string;
      workspaceId: string;
      videoId?: string | null;
    },
    queryable?: PgQueryable
  ): Promise<boolean> {
    if (!isUuid(input.userId) || !isUuid(input.workspaceId)) {
      return false;
    }

    const q = queryable ?? requirePg(this.pg);
    const rows = input.videoId
      ? await q<Array<{ id: string }>>`
          SELECT id FROM analytics_events
          WHERE event_name = 'landing_video_pasted'
            AND account_id IS NULL
            AND properties->>'videoId' = ${input.videoId}
          ORDER BY created_at DESC, seq DESC
          LIMIT 1
        `
      : await q<Array<{ id: string }>>`
          SELECT id FROM analytics_events
          WHERE event_name = 'landing_video_pasted'
            AND account_id IS NULL
          ORDER BY created_at DESC, seq DESC
          LIMIT 1
        `;

    const target = rows[0];
    if (!target) {
      return false;
    }

    const updated = await q<Array<{ id: string }>>`
      UPDATE analytics_events
      SET account_id = ${input.userId},
          workspace_id = COALESCE(workspace_id, ${input.workspaceId})
      WHERE id = ${target.id} AND account_id IS NULL
      RETURNING id
    `;
    return updated.length > 0;
  }

  async listEventsForUser(filter: ListEventsFilter): Promise<AnalyticsEventsResponseDto> {
    const countsByEvent = Object.fromEntries(
      ALL_ANALYTICS_EVENT_NAMES.map((name) => [name, 0])
    ) as Record<TrackedAnalyticsEventName, number>;

    if (!isUuid(filter.userId) || (filter.projectId && !isUuid(filter.projectId))) {
      return {
        events: [],
        summary: {
          totalCount: 0,
          countsByEvent,
          firstStrongMomentSeen: false,
          trialClipDownloaded: false
        }
      };
    }

    const sql = requirePg(this.pg);
    const rows = await sql`
      SELECT id, account_id, workspace_id, project_id, event_name, properties, created_at
      FROM analytics_events
      WHERE account_id = ${filter.userId}
        ${filter.projectId ? sql`AND project_id = ${filter.projectId}` : sql``}
        ${filter.eventName ? sql`AND event_name = ${filter.eventName}` : sql``}
      ORDER BY created_at ASC, seq ASC
    `;

    const events: AnalyticsEventDto[] = rows.map((raw) => {
      const parsed = analyticsRowSchema.parse(raw);
      return {
        id: parsed.id,
        userId: parsed.account_id,
        workspaceId: parsed.workspace_id,
        projectId: parsed.project_id,
        eventName: parsed.event_name,
        properties: parseProperties(parsed.properties),
        createdAt: parsed.created_at
      };
    });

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

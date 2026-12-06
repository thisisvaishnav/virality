import { randomUUID } from "node:crypto";
import type { AppDatabase } from "../db/database.js";
import type { Clock } from "../adapters/ports.js";
import { ANALYTICS_EVENT_NAMES, type AnalyticsEventName } from "../../shared/types.js";

const VALID_EVENTS: ReadonlySet<string> = new Set(ANALYTICS_EVENT_NAMES);

export interface TrackEventInput {
  userId?: string | null;
  workspaceId?: string | null;
  projectId?: string | null;
  eventName: AnalyticsEventName;
  properties?: Record<string, unknown>;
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
}

import type { CardSeverity } from "@/lib/agents/cards/domain";

/**
 * The event outbox's model (spec 5.2): one normalized event, whatever its source, and the one
 * port a source implements. A new integration (GitHub, Slack…) is one more adapter behind
 * `EventSource`; the outbox, the triggers and the routines do not change.
 */

export type EventSubject = { kind: string; id: string; name?: string };

/** One event as a source emits it. */
export type AgentEventInput = {
  projectId: string;
  organizationId: string;
  source: string;
  /** `<source>.<what>`, as `alert.fired` or `traces.window`. */
  type: string;
  occurredAt: Date;
  subjects: EventSubject[];
  payload: Record<string, unknown>;
  /** A hint: the routine decides what it is worth. */
  severity: CardSeverity;
  /** Stable for the same happening: a second collect of it writes nothing. */
  dedupeKey: string;
};

export type AgentEvent = AgentEventInput & { id: string; seq: number; createdAt: Date };

/** The projects a collect reads, with the `agents` flag on. */
export type EventProject = { projectId: string; organizationId: string };

export type CollectWindow = {
  projects: readonly EventProject[];
  /** Read what happened from here… */
  since: Date;
  /** …to here. A windowed source emits only the windows that ended by now. */
  now: Date;
};

/** A source of events: an adapter that reads one part of the platform and emits events. */
export interface EventSource {
  /** The `source` of its events. */
  readonly name: string;
  collect(window: CollectWindow): Promise<AgentEventInput[]>;
  /**
   * For a source that compares with what it saw before: remember these events, once they are in
   * the outbox. `collect` stays a read, so a failed write loses nothing.
   */
  commit?(events: readonly AgentEventInput[]): Promise<void>;
}

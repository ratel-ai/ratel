import { type Config, getConfig } from "@/config";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import type { PiiType } from "@/lib/ingest/pii/catalogue";
import { piiHashKey } from "@/lib/ingest/pii/hash";
import { policyOf } from "@/lib/ingest/pii/presets";
import type { RedactionOutcome } from "@/lib/ingest/pii/redact";
import { loadPiiSettings, type StoredPiiSettings } from "@/lib/ingest/pii/store";
import {
  type RedactableLogRow,
  type RedactableRuntimeEvent,
  redactLogRows,
  redactRuntimeEvents,
  redactSpans,
} from "@/lib/ingest/pii/telemetry";
import type { PiiDetector, PiiPolicy } from "@/lib/ingest/pii/types";
import { isLocalEnvironment } from "@/lib/platform/environment";
import { getLogger } from "@/lib/platform/logger";
import { piiRedactionDecided } from "@/lib/platform/pii-redaction-flag";
import { reportServerException } from "@/lib/platform/telemetry";

/** How long a project's choice is kept: a change takes effect within it. */
const POLICY_MS = 60_000;

export type PiiSignal = "traces" | "logs" | "events";

/** One line per batch that had a finding or a failure. Counts only: no value. */
export interface PiiBatchReport {
  projectId: string;
  signal: PiiSignal;
  found: number;
  failed: number;
  types: Partial<Record<PiiType, number>>;
  ms: number;
}

export interface PiiIngestDeps {
  /** The project's row; null when it never chose. */
  settings(projectId: string): Promise<StoredPiiSettings | null>;
  /** The `piiRedaction` switch for the project. It rejects when the switch cannot be read. */
  available(projectId: string): Promise<boolean>;
  now(): number;
  /**
   * The deployment's secret for hashed tokens (TRACE_SIGNALS_HASH_SALT, as the turn ledger). Null
   * in a deployed environment without one: no token is made, each value is its label.
   */
  secret(): string | null;
  /** The detectors, in order. Absent, the rules. */
  detectors?: readonly PiiDetector[];
  report?(batch: PiiBatchReport): void;
  /** A value that could not be checked (it was stored as `[REDACTION_FAILED]`). */
  captureFailure?(error: unknown, batch: PiiBatchReport): void;
}

export type PiiIngest = ReturnType<typeof createPiiIngest>;

const logger = getLogger("ingest/pii");

/**
 * What the ingest routes and the queue's workers take. One for all of them, so that a process
 * keeps one cache of each project's choice.
 */
export const piiIngest = createPiiIngest({
  settings: (projectId) => loadPiiSettings(projectId),
  // Not `piiRedactionOn`: a switch that cannot be read is not "off" here.
  available: (projectId) => piiRedactionDecided({ projectId }),
  now: Date.now,
  secret: () => piiHashSecret(),
  report: ({ projectId, signal, found, failed, types, ms }) =>
    logger.info({ project_id: projectId, signal, found, failed, types, ms }, "pii redacted"),
  captureFailure: (error, { projectId, signal, failed }) =>
    reportServerException(error, "system:ingest", {
      operation: "pii_redaction",
      project_id: projectId,
      signal,
      failed,
    }),
});

/** Only a local environment hashes under this public value. */
export const DEV_PII_HASH_SECRET = "ratel-pii-dev-secret";

/**
 * The deployment's secret for hashed tokens: TRACE_SIGNALS_HASH_SALT, the secret the turn ledger
 * hashes end users with. A local environment falls back to a public development value; a deployed
 * one without it gets null and makes no token, rather than a token anyone could recompute.
 */
export function piiHashSecret(
  config: Pick<Config, "app" | "traceSignals"> = getConfig(),
): string | null {
  const configured = config.traceSignals.hashSalt;
  if (configured) return configured;
  return isLocalEnvironment(config.app.environment) ? DEV_PII_HASH_SECRET : null;
}

export function createPiiIngest(deps: PiiIngestDeps) {
  const kept = new Map<string, { policy: PiiPolicy | null; at: number }>();

  return { enabled, spans, logs, events };

  /**
   * Whether the project redacts. Its raw request body must then not be kept. Throws when the
   * switch or the choice cannot be read: a batch is not stored without knowing, and a failed read
   * is not kept.
   */
  async function enabled(projectId: string): Promise<boolean> {
    return (await policy(projectId)) !== null;
  }

  /**
   * Masks the spans of a batch that is about to be stored, in place. `sessionKeys`: the project's
   * own session id keys (ADR-0026).
   */
  async function spans(
    projectId: string,
    batch: readonly DecodedSpan[],
    sessionKeys?: readonly string[],
  ): Promise<void> {
    await run(projectId, "traces", (rules, options) =>
      redactSpans(batch, rules, { ...options, sessionKeys }),
    );
  }

  /** Masks the body and the attributes of log rows that are about to be stored, in place. */
  async function logs(projectId: string, rows: readonly RedactableLogRow[]): Promise<boolean> {
    return run(projectId, "logs", (rules, options) => redactLogRows(rows, rules, options));
  }

  /** Masks runtime events that are about to be stored, in place. */
  async function events(
    projectId: string,
    batch: readonly RedactableRuntimeEvent[],
  ): Promise<boolean> {
    return run(projectId, "events", (rules, options) => redactRuntimeEvents(batch, rules, options));
  }

  async function run(
    projectId: string,
    signal: PiiSignal,
    redact: (
      rules: PiiPolicy,
      options: { detectors?: readonly PiiDetector[]; pause: () => Promise<void> },
    ) => Promise<RedactionOutcome>,
  ): Promise<boolean> {
    const rules = await policy(projectId);
    if (!rules) return false;
    const started = performance.now();
    const outcome = await redact(rules, {
      ...(deps.detectors ? { detectors: deps.detectors } : {}),
      // The rules are synchronous: between chunks the process takes its other work.
      pause: () => new Promise<void>((resolve) => setImmediate(resolve)),
    });
    let found = 0;
    for (const count of outcome.counts.values()) found += count;
    if (found === 0 && outcome.failed === 0) return true;
    const batch: PiiBatchReport = {
      projectId,
      signal,
      found,
      failed: outcome.failed,
      types: Object.fromEntries(outcome.counts),
      ms: Math.round(performance.now() - started),
    };
    deps.report?.(batch);
    if (outcome.failed > 0) {
      deps.captureFailure?.(
        new Error("PII Redaction could not check a value", { cause: outcome.errors[0] }),
        batch,
      );
    }
    return true;
  }

  /** The project's policy, or null when it does not redact. */
  async function policy(projectId: string): Promise<PiiPolicy | null> {
    const now = deps.now();
    const known = kept.get(projectId);
    if (known && now - known.at < POLICY_MS) return known.policy;
    let made: PiiPolicy | null = null;
    if (await deps.available(projectId)) {
      const settings = await deps.settings(projectId);
      if (settings?.enabled) made = policyOf(settings, piiHashKey(settings.salt, deps.secret()));
    }
    kept.set(projectId, { policy: made, at: now });
    return made;
  }
}

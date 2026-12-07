import type { FlagSubject } from "@/lib/contracts/feature-flags";
import {
  type FeatureFlagDeps,
  featureDecision,
  featureEnabled,
  featureOffForAll,
} from "@/lib/platform/experimental-features";

/**
 * `piiRedaction`: PII Redaction (ADR-0019). On, a project's Settings have a Privacy tab, and the
 * telemetry of a project that turned redaction on there is redacted before it is stored. Off, the
 * tab is hidden and ingest redacts nothing, whatever a project's row says.
 *
 * A core switch (ADR-0004), off by default. Without the edition's flags port it is one switch for
 * the deployment, read from the configuration; with it, the edition decides it for the project
 * (`featureEnabled`). It lives in the platform layer because ingest and the console both read it.
 */
export const PII_REDACTION_FLAG = "piiRedaction" as const;

/** Whether PII Redaction is available to this subject (a project, at least). Never throws: a failed decision is off. */
export function piiRedactionOn(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled(PII_REDACTION_FLAG, subject, deps);
}

/**
 * The same decision for ingest, where "off" stores a project's telemetry as it was sent. It
 * rejects when the edition's read fails: ingest then stores nothing of the batch, and the sender
 * or the queue tries again (ADR-0019).
 */
export function piiRedactionDecided(
  subject: FlagSubject,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureDecision(PII_REDACTION_FLAG, subject, deps);
}

/**
 * Whether the switch is off for every project, known with no project: a page answers 404 and the
 * settings frame hides the tab before any project is read.
 */
export function piiRedactionOffForAll(deps: Partial<FeatureFlagDeps> = {}): boolean {
  return featureOffForAll(PII_REDACTION_FLAG, deps);
}

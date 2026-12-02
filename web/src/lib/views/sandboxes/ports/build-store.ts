import type { SmokeResult } from "../domain/contract";
import type { SandboxVersion } from "../domain/version";

/** The preparation state of versions, for the build job. */
export interface BuildStore {
  /** `uploaded` to `preparing`. Null when the version has another status. */
  claim(projectId: string, versionId: string, now: Date): Promise<SandboxVersion | null>;
  heartbeat(versionId: string, now: Date): Promise<void>;
  /**
   * Keeps the SHA-256 of the run token of a `preparing` version's smoke check (null removes it).
   * The simulate route takes the token for the run id of the check: the version's id.
   */
  setSmokeToken(versionId: string, tokenHash: string | null): Promise<void>;
  /** The `preparing` version whose smoke check holds the token, as the run it stands for. */
  smokeOfToken(tokenHash: string): Promise<{ id: string; projectId: string } | null>;
  /**
   * Ends a build. It changes a version that is `preparing` only. False when the version was not
   * `preparing` (e.g. `failStopped` failed it), so nothing changed.
   */
  finish(versionId: string, outcome: BuildOutcome, now: Date): Promise<boolean>;
  /** Keeps an `uploaded` version unbuilt, with the reason. */
  leaveUnbuilt(projectId: string, versionId: string, reason: string): Promise<void>;
  /** The running build jobs whose build sent a heartbeat after `since`. */
  liveJobIds(since: Date): Promise<string[]>;
  /** Fails the builds with no heartbeat after `since`. Returns how many. */
  failStopped(since: Date, reason: string, now: Date): Promise<number>;
  /** The `uploaded` versions with no reason and no waiting job, created before `before`. */
  listUnqueued(before: Date): Promise<Array<{ projectId: string; versionId: string }>>;
}

export type BuildOutcome =
  | { status: "ready"; imageRef: string; smoke: SmokeResult; log: string }
  /** `smoke` is null when the build failed before the smoke check. */
  | { status: "failed"; reason: string; smoke: SmokeResult | null; log: string };

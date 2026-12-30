import type { UsageCheck, UsageRefusal } from "@/lib/contracts/usage-limits";
import type { CreateVersionInput } from "../domain/config";
import type { VersionOrigin } from "../domain/origin";
import type { SandboxVersion, VersionSource } from "../domain/version";

/**
 * A version to add. `image` is absent for a version that a builder pushed in process, and null for
 * a source build (`ratel_build`): Docker builds it in the prepare VM.
 */
export type NewVersion = Omit<CreateVersionInput, "image"> & {
  image?: CreateVersionInput["image"] | null;
  projectId: string;
  apiKeyId: string | null;
  /** `push` when not set. */
  source?: VersionSource;
  /** None when not set. */
  origin?: VersionOrigin | null;
};

/** The versions of a project. Every read and write names the project. */
export interface VersionStore {
  /**
   * Adds a version when `check` passes. `check` gets the number of versions of this UTC day. Two
   * pushes of a project at the same time do not see the same number.
   */
  create(
    input: NewVersion,
    check: (today: number) => Promise<UsageCheck>,
  ): Promise<{ ok: true; version: SandboxVersion } | UsageRefusal>;
  get(projectId: string, versionId: string): Promise<SandboxVersion | null>;
  /**
   * The newest first. `sandboxName`: only the versions of that sandbox. `newestReadyOfEach`: the
   * version of each sandbox that a run by name takes comes too when it is older than the limit, so
   * a busy sandbox hides no other one. A sandbox with none gives its newest `ready` version.
   */
  list(
    projectId: string,
    limit: number,
    options?: { sandboxName?: string; newestReadyOfEach?: boolean },
  ): Promise<SandboxVersion[]>;
  /** The version that a run by name takes: the newest `ready` one that is not `onlyById`. */
  newestReady(projectId: string, name: string): Promise<SandboxVersion | null>;
  /** `uploading` to `uploaded`. False when the version has another status. */
  markUploaded(projectId: string, versionId: string): Promise<boolean>;
}

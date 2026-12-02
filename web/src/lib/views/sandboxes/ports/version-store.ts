import type { UsageCheck, UsageRefusal } from "@/lib/contracts/usage-limits";
import type { CreateVersionInput } from "../domain/config";
import type { SandboxVersion } from "../domain/version";

/** A version to add. `image` is absent for a version that a builder pushed in process. */
export type NewVersion = Omit<CreateVersionInput, "image"> & {
  image?: CreateVersionInput["image"];
  projectId: string;
  apiKeyId: string | null;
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
  /** The newest first. `sandboxName`: only the versions of that sandbox. */
  list(
    projectId: string,
    limit: number,
    options?: { sandboxName?: string },
  ): Promise<SandboxVersion[]>;
  /** The newest `ready` version of the sandbox with this name. */
  newestReady(projectId: string, name: string): Promise<SandboxVersion | null>;
  /** `uploading` to `uploaded`. False when the version has another status. */
  markUploaded(projectId: string, versionId: string): Promise<boolean>;
}

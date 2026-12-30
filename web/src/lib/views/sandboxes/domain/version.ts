import type { RatelYaml } from "./config";
import type { SmokeResult } from "./contract";
import type { VersionOrigin } from "./origin";

/** `retired`: a ready version whose snapshot the retention deleted (`snapshot-sweep.ts`). It never runs again. */
export const VERSION_STATUSES = [
  "uploading",
  "uploaded",
  "preparing",
  "ready",
  "failed",
  "retired",
] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

/**
 * How the image of a version came: `push`, a tarball of `ratel push` (`docker save`), or
 * `ratel_build`, a tarball of the repository at the commit that Ratel builds (`Build on Ratel`).
 */
export type VersionSource = "push" | "ratel_build";

/** One pushed version. Only its preparation state and its retirement change after the push. */
export type SandboxVersion = {
  id: string;
  projectId: string;
  sandboxId: string;
  name: string;
  /** The parsed `ratel.yaml`. */
  config: RatelYaml;
  /** The pushed image. Null for a version pushed before images. */
  image: { digest: string; platform: string | null } | null;
  /** Null when the push had no git information. */
  git: { commit: string; dirty: boolean } | null;
  /** The branch and pull request of the commit, as its push or build recorded them. */
  origin?: VersionOrigin | null;
  /** A run by name never takes it: its code is not on the default branch (`by-name.ts`). */
  onlyById?: boolean;
  /** The tarball: of the image (gzip of `docker save`), or of the source for `ratel_build`. */
  bundle: { sha256: string; bytes: number };
  /** `push` when not set. */
  source?: VersionSource;
  status: VersionStatus;
  /** Why the preparation failed or did not start. */
  reason: string | null;
  /**
   * The name of the snapshot that holds the loaded image. Set when the version is ready. A retired
   * version keeps it until the snapshot is deleted.
   */
  imageRef: string | null;
  smoke: SmokeResult | null;
  buildLog: string | null;
  /** When its build started. Null: it waits for its build. */
  buildStartedAt?: Date | null;
  createdAt: Date;
};

/** Where a version's tarball is in the bundle store. */
export function bundleKey(version: Pick<SandboxVersion, "projectId" | "id">): string {
  return `${version.projectId}/${version.id}.tar.gz`;
}

/**
 * The wire shape (`version.schema.json`). It has no snapshot name and no preparation log. `url` is
 * the page of the version on Ratel.
 */
export function versionView(version: SandboxVersion, url?: string) {
  return {
    versionId: version.id,
    name: version.name,
    status: version.status,
    reason: version.reason,
    ...(version.image
      ? {
          image: {
            digest: version.image.digest,
            ...(version.image.platform ? { platform: version.image.platform } : {}),
          },
        }
      : {}),
    git: version.git,
    bundle: version.bundle,
    config: version.config,
    ...(version.smoke ? { smoke: version.smoke } : {}),
    createdAt: version.createdAt.toISOString(),
    ...(url ? { url } : {}),
  };
}

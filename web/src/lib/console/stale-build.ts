import { unstable_isUnrecognizedActionError } from "next/navigation";
import { track } from "@/lib/platform/track-client";

/**
 * RC-526: a tab loaded before a deploy still runs the old build. Two things then fail:
 * - a server action call: the new server does not know the old action id (UnrecognizedActionError);
 * - a lazy chunk load: the old build's chunk is gone from the server (ChunkLoadError, or a failed
 *   `import()`).
 * Only a reload of the page fixes both. `recoverFromStaleBuild` reloads once (the URL stays), and
 * a marker in session storage stops a reload loop when the reload does not help.
 */
export const STALE_BUILD_MESSAGE = "A new version of Ratel is available. Reload the page.";

/** A second stale build inside this window after a reload does not reload again. */
export const RELOAD_WINDOW_MS = 5 * 60_000;

/** What failed: a lazy chunk of the old build, or a server action of the old build. */
export type StaleBuildKind = "chunk" | "action";

/** Where the error was seen: an error boundary, an unhandled error, or a component that caught it. */
export type StaleBuildSource = "boundary" | "unhandled" | "caught";

export type StaleBuildRecoveryDeps = {
  /** The state of this page: true once a reload is asked for. */
  page: { reloading: boolean };
  storage: () => Pick<Storage, "getItem" | "setItem">;
  now: () => number;
  pathname: () => string;
  reload: () => void;
  track: (event: string, properties: Record<string, unknown>) => void;
};

const MARKER_KEY = "ratel:stale-build-reload";

const thisPage = { reloading: false };

const CHUNK_MESSAGES = [
  /^Failed to load chunk /, // Turbopack
  /^Loading (CSS )?chunk \S+ failed/, // webpack
  /Failed to fetch dynamically imported module/, // Chromium import()
  /error loading dynamically imported module/, // Firefox import()
  /Importing a module script failed/, // Safari import()
];

const ACTION_MESSAGE = /^Server Action "[^"]*" was not found on the server/;

/** Next sets this response header when the server does not know the called action id. */
const ACTION_NOT_FOUND_HEADER = "x-nextjs-action-not-found";

/** True when an error comes from a tab that runs an older (or newer) build than the server. */
export function isStaleBuildError(error: unknown): boolean {
  return staleBuildKind(error) !== null;
}

/**
 * Reloads the page when `error` is a stale build and no reload happened in the last
 * `RELOAD_WINDOW_MS`. Reports a reload, or a skipped one, as a known event (not an exception).
 * Returns true when the page reloads.
 */
export function recoverFromStaleBuild(
  error: unknown,
  source: StaleBuildSource,
  deps: StaleBuildRecoveryDeps = browserDeps(),
): boolean {
  const kind = staleBuildKind(error);
  if (kind === null) return false;
  // The page is going away: one failure can arrive twice (its response and its rejection).
  if (deps.page.reloading) return true;
  const properties = {
    kind,
    source,
    pathname: deps.pathname(),
    message: messageOf(error).slice(0, 300),
  };
  const now = deps.now();
  let storage: ReturnType<StaleBuildRecoveryDeps["storage"]>;
  let last: number;
  try {
    storage = deps.storage();
    last = Number(storage.getItem(MARKER_KEY));
  } catch {
    // Without a marker a reload could loop: leave the error to the page.
    deps.track("stale_build_reload_skipped", { ...properties, reason: "no_storage" });
    return false;
  }
  // A marker in the future means the clock moved: it must not block reloads.
  if (Number.isFinite(last) && last > 0 && last <= now && now - last < RELOAD_WINDOW_MS) {
    deps.track("stale_build_reload_skipped", { ...properties, reason: "recent_reload" });
    return false;
  }
  try {
    storage.setItem(MARKER_KEY, String(now));
  } catch {
    deps.track("stale_build_reload_skipped", { ...properties, reason: "no_storage" });
    return false;
  }
  deps.track("stale_build_reload", properties);
  deps.page.reloading = true;
  deps.reload();
  return true;
}

/**
 * The stale-build error of a server action response, or null. Next marks an unknown action id
 * with a response header, so this sees the failure also when a component catches the error and
 * shows its own message.
 */
export function unknownActionError(
  requestHeaders: Headers | undefined,
  responseHeaders: Headers,
): Error | null {
  if (responseHeaders.get(ACTION_NOT_FOUND_HEADER) !== "1") return null;
  const actionId = requestHeaders?.get("next-action") ?? "";
  return new Error(`Server Action "${actionId}" was not found on the server.`);
}

/** Which part of the old build failed, or null when the error is not a stale build. */
export function staleBuildKind(error: unknown): StaleBuildKind | null {
  if (!(error instanceof Error)) return null;
  const { name, message } = error;
  if (ACTION_MESSAGE.test(message) || unstable_isUnrecognizedActionError(error)) return "action";
  if (name === "ChunkLoadError") return "chunk";
  if (CHUNK_MESSAGES.some((pattern) => pattern.test(message))) return "chunk";
  return null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function browserDeps(): StaleBuildRecoveryDeps {
  return {
    page: thisPage,
    storage: () => window.sessionStorage,
    now: () => Date.now(),
    pathname: () => window.location.pathname,
    // A reload keeps the URL, with its query and its hash.
    reload: () => window.location.reload(),
    track,
  };
}

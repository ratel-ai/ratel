import type { ServerEvalView } from "../service";

/**
 * Where a person is on the way to the first eval of a server: settings, build, tools, first eval.
 * The page shows this step with one main action, and the MCP tools give it as the next step. Pure.
 */
export const SETUP_STEPS = ["settings", "build", "tools", "eval"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export type SetupState = {
  /** The present step. `done`: the server has an eval. Null: the server cannot run (`problem`). */
  step: SetupStep | "done" | null;
  /** `running`: Ratel works on the step. `failed`: the last try did not work. */
  state: "waiting" | "running" | "failed";
};

type Server = Pick<
  ServerEvalView,
  "problem" | "image" | "check" | "tools" | "evals" | "hosts" | "secrets"
>;

export function setupOf(server: Server): SetupState {
  const { problem, image, check, tools, evals, hosts, secrets } = server;
  const at = (step: SetupState["step"], state: SetupState["state"] = "waiting") => ({
    step,
    state,
  });
  if (problem) return at(null);
  if (image.building) return at("build", "running");
  // Also with an older image that is ready: a run would take that one, and not the new code.
  if (image.error !== null || image.newest?.status === "failed") return at("build", "failed");
  // The button of the settings also builds. A secret or a host saves the profile too, so a profile
  // does not end the step: only an image does.
  if (!image.readyVersionId) return at("settings");
  if (image.outdated) return at("build");
  if (check.state === "running") return at("tools", "running");
  const blocked = hosts.some(({ state }) => state === "refused") || secrets.some(({ set }) => !set);
  // A run needs each secret and no refused host, so no tool read can start.
  if (blocked) return at("settings");
  if (check.state === "failed") return at("tools", "failed");
  if (tools.length === 0) return at("tools");
  return at(evals.length === 0 ? "eval" : "done");
}

/** The next action after a failed build, in simple words. */
export function buildAdvice(log: string): string {
  if (/failed to (?:calculate checksum|compute cache key)/i.test(log)) {
    return "The Dockerfile copies a file that is not in the build context. Change the build context in the settings, then build again.";
  }
  if (/target stage .* could not be found/i.test(log)) {
    return "The Dockerfile has no stage with this name. Choose another stage in the settings, then build again.";
  }
  return "Read the end of the output, change the settings below or the Dockerfile, then build again.";
}

/** The next action after a failed start or a failed tool read, in simple words. */
export function adviceFor(reason: string): string {
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden/i.test(reason)) {
    return "The server asks for a login. Add a test key under Secrets, then choose it as the token of the server.";
  }
  if (/\b(404|405)\b|not found/i.test(reason)) {
    return "The server answers, but not on this path. Check the path in the settings.";
  }
  if (/^Nothing listens on the port/.test(reason)) {
    return "Check the port in the settings. When the port is correct, the server needs more time or waits for something that it cannot reach.";
  }
  if (/^The server stopped/.test(reason)) {
    return "Read the end of the log. A server often stops because a variable, a secret or a database is missing.";
  }
  if (/^The seed command/.test(reason)) return "Correct the seed command in the settings.";
  return "Read the end of the log, change the settings, then try again.";
}

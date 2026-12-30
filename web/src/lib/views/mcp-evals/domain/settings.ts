import type { ServerContainerFacts } from "../../repositories/code-mcp-servers/domain/container";
import type { CodeMcpServerRow } from "../../repositories/code-mcp-servers/schema";
import { DEFAULT_SERVER_PORT, type EvalProfile, profileSchema } from "./profile";

/**
 * The settings of an eval profile that the code of a server shows: the Dockerfile, its stage and
 * its context, the port and the path. Each value says where it comes from, and whether it is a
 * guess, so the page can ask a person to check it. Pure.
 */
export type CodeFacts = Pick<CodeMcpServerRow, "transports" | "dockerfilePath"> & {
  container: ServerContainerFacts | null;
};

export type CodeSetting<T> = {
  value: T;
  /** False: a guess. */
  certain: boolean;
  /** Where the value comes from, for a person. */
  from: string;
};

export type CodeSettings = {
  dockerfile: CodeSetting<string | null>;
  buildTarget: CodeSetting<string | null>;
  buildContext: CodeSetting<string | null>;
  port: CodeSetting<number>;
  path: CodeSetting<string>;
};

/** The stage that a repository makes for its evals: Ratel builds it when it is there. */
export const EVALS_STAGE = "evals";
const DEFAULT_PATH = "/mcp";
const NOT_READ = "Ratel did not read this Dockerfile yet.";
/** The settings that follow a change of the Dockerfile or its stage. */
const FOLLOWING = ["buildTarget", "buildContext", "port"] as const;

/** What the code shows for the Dockerfile and the stage of `choice`, or for the ones that it proposes. */
export function codeSettings(
  { container, dockerfilePath }: CodeFacts,
  choice: Partial<Pick<EvalProfile, "dockerfile" | "buildTarget">> = {},
): CodeSettings {
  const path = choice.dockerfile ?? dockerfilePath;
  const file = container?.dockerfiles.find((one) => one.path === path);
  const stages = file?.stages ?? [];
  const last = stages.at(-1);
  const evals = stages.some(({ name }) => name === EVALS_STAGE) ? EVALS_STAGE : null;
  const target = choice.buildTarget === undefined ? evals : choice.buildTarget;
  const stage = target === null ? last : stages.find(({ name }) => name === target);
  const port = stage?.port ?? null;
  const endpoint = container?.endpoint ?? null;
  return {
    dockerfile: {
      value: path,
      certain: path !== null,
      from: path === null ? "Ratel found no Dockerfile near the server." : "Found in the code.",
    },
    buildTarget: {
      value: target,
      certain: target !== null || stages.length === 1,
      from:
        target !== null
          ? `The stage ${target} of the Dockerfile.`
          : stages.length > 1
            ? `A guess: Docker builds the last stage${last?.name ? `, ${last.name}` : ""}.`
            : file
              ? "The Dockerfile has one stage."
              : NOT_READ,
    },
    buildContext: {
      value: file?.context.path ?? null,
      certain: file?.context.certain ?? false,
      from: file?.context.certain
        ? "The folder that has each file that the Dockerfile copies."
        : "A guess: the folder of the Dockerfile.",
    },
    port: {
      value: port ?? DEFAULT_SERVER_PORT,
      certain: port !== null,
      from:
        port !== null
          ? `Read from ${path}.`
          : file
            ? "A guess: Ratel read no port in the Dockerfile."
            : `A guess. ${NOT_READ}`,
    },
    path: {
      value: endpoint?.path ?? DEFAULT_PATH,
      certain: endpoint?.certain ?? false,
      from: endpoint
        ? `${endpoint.certain ? "Read from" : "A guess from"} ${endpoint.file}.`
        : "A guess: the usual path of an MCP server.",
    },
  };
}

/** False: the last detection did not read the Dockerfile of the profile, so its stages are not known. */
export function dockerfileRead(
  { container }: Pick<CodeFacts, "container">,
  dockerfile: string | null,
): boolean {
  return (
    dockerfile === null || Boolean(container?.dockerfiles.some(({ path }) => path === dockerfile))
  );
}

/** The profile of a server that nobody has set, from what its code shows. */
export function defaultProfile(server: CodeFacts): EvalProfile {
  const stdioOnly =
    server.transports.length > 0 && server.transports.every((one) => one === "stdio");
  const { dockerfile, buildTarget, buildContext, port, path } = codeSettings(server);
  const known = profileSchema.safeParse({
    transport: stdioOnly ? "stdio" : "http",
    dockerfile: dockerfile.value,
    buildTarget: buildTarget.value,
    buildContext: buildContext.value,
    port: port.value,
    path: path.value,
  });
  // A path of the code that the profile does not take must not stop the page.
  return known.success
    ? known.data
    : profileSchema.parse({ transport: stdioOnly ? "stdio" : "http" });
}

/** The stored profile of a server, else the one of its code. */
export function profileOf(server: CodeFacts, stored: EvalProfile | null | undefined): EvalProfile {
  if (!stored) return defaultProfile(server);
  const profile = profileSchema.parse(stored);
  // A profile from before the choice of a Dockerfile names none: the build takes the found one.
  return { ...profile, dockerfile: profile.dockerfile ?? server.dockerfilePath };
}

/**
 * The profile with a change. A new Dockerfile or a new stage brings its own stage, context and
 * port, for each one that the change leaves out and that a person did not set to another value.
 */
export function withCodeSettings(
  before: EvalProfile,
  change: Record<string, unknown>,
  server: CodeFacts,
): Record<string, unknown> {
  const after: Record<string, unknown> = { ...before, ...change };
  const moved = (["dockerfile", "buildTarget"] as const).some(
    (field) => field in change && change[field] !== before[field],
  );
  if (!moved) return after;
  const text = (field: string) => (typeof after[field] === "string" ? String(after[field]) : null);
  const old = codeSettings(server, before);
  const next = codeSettings(server, {
    dockerfile: text("dockerfile"),
    ...("buildTarget" in change ? { buildTarget: text("buildTarget") } : {}),
  });
  for (const field of FOLLOWING) {
    const followed =
      before[field] === old[field].value || (field === "buildContext" && before[field] === null);
    if (!(field in change) && followed) after[field] = next[field].value;
  }
  return after;
}

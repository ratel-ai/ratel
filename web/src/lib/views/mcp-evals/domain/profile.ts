import { z } from "zod";
import { secretNameSchema } from "@/lib/views/sandboxes/domain/config";
import type { CodeMcpServerRow } from "../../repositories/code-mcp-servers/schema";

/**
 * The eval profile of an MCP server: how its container starts, and what it may use. The secrets
 * are names only: their values are sealed, and an eval reads no secret of the project or of a
 * sandbox. `disposableData` is a person's word that a tool which writes can run.
 */

const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** A name that says that its value is a secret. */
const SECRET_LIKE =
  /(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|API_?KEY|ACCESS_?KEY|_KEY$|_PAT$|DSN|DATABASE_URL)/i;
export const MAX_HOSTS = 50;
const MAX_ENV = 100;
const MAX_ENV_VALUE = 4_000;
export const DEFAULT_SERVER_PORT = 8080;

/** A path of the repository, from its root. It never leaves it. */
const repositoryPath = z
  .string()
  .trim()
  .regex(/^(?!\/)(?!.*(^|\/)\.\.(\/|$))[^\0\r\n]{1,500}$/, "Give a path inside the repository.");

/** One host name: no scheme, no port, no wildcard and no IP address. */
export const hostSchema = z
  .string()
  .trim()
  .transform((text) => text.toLowerCase().replace(/\.$/, ""))
  .refine((host) => HOST.test(host), {
    message: "Give one host name, for example api.example.com: no scheme, port, wildcard or IP.",
  });

export const profileSchema = z
  .object({
    transport: z.enum(["http", "stdio"]),
    /** The Dockerfile, from the root of the repository. Null: the one nearest to the server. */
    dockerfile: repositoryPath
      .refine((path) => !path.split("/").some((part) => part.startsWith("-")), {
        message: "A part of the path must not start with -.",
      })
      .nullable()
      .default(null),
    /** The stage to build (`docker build --target`). Null: the last one. */
    buildTarget: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, "Give the name of one stage of the Dockerfile.")
      .nullable()
      .default(null),
    /**
     * The build context of the Dockerfile, from the root of the repository. Null: the folder of the
     * Dockerfile. A monorepo often needs `.`.
     */
    buildContext: repositoryPath.nullable().default(null),
    /** The port of the server in its container, as `$PORT` too. */
    port: z.number().int().min(1).max(65535).default(DEFAULT_SERVER_PORT),
    /** The path of the Streamable HTTP endpoint. */
    path: z
      .string()
      .regex(/^\/[A-Za-z0-9._~/-]{0,200}$/, "Give a path that starts with /.")
      .default("/mcp"),
    /** Replaces the command of the image. */
    command: z.array(z.string().min(1).max(1_000)).max(50).nullable().default(null),
    /** Runs in the container before the first call, with `sh -c`. */
    seedCommand: z.string().trim().min(1).max(4_000).nullable().default(null),
    env: z
      .record(
        z.string().regex(ENV_NAME),
        z
          .string()
          .max(MAX_ENV_VALUE)
          .regex(/^[^\r\n\0]*$/),
      )
      .refine((env) => Object.keys(env).length <= MAX_ENV, `at most ${MAX_ENV} variables`)
      .refine((env) => !Object.keys(env).some((name) => /^RATEL_/i.test(name)), {
        message: "A name must not start with RATEL_.",
      })
      .superRefine((env, ctx) => {
        const secret = Object.keys(env).find((name) => SECRET_LIKE.test(name));
        if (!secret) return;
        ctx.addIssue({
          code: "custom",
          message: `${secret} looks like a secret. Add its name to the secrets of the profile, and set its value there.`,
        });
      })
      .default({}),
    hosts: z
      .array(hostSchema)
      .max(MAX_HOSTS)
      .transform((hosts) => [...new Set(hosts)])
      .default([]),
    secretNames: z
      .array(secretNameSchema)
      .max(MAX_ENV)
      .transform((names) => [...new Set(names)])
      .default([]),
    /** The secret that goes as `Authorization: Bearer` to a server that asks for a login. */
    tokenSecret: secretNameSchema.nullable().default(null),
    disposableData: z.boolean().default(false),
    /**
     * The date that the reference agent gets as today, for a server whose test data is from a fixed
     * time. Null: the current UTC date.
     */
    agentDate: z.iso.date("Give a real date as YYYY-MM-DD.").nullable().default(null),
  })
  .refine(
    ({ tokenSecret, secretNames }) => tokenSecret === null || secretNames.includes(tokenSecret),
    {
      path: ["tokenSecret"],
      message: "The token must be one of the secrets of the profile.",
    },
  );
export type EvalProfile = z.output<typeof profileSchema>;

/** Why evals of this server cannot start, with the next step, or null. */
export function serverProblem(
  server: Pick<CodeMcpServerRow, "dockerfilePath" | "container" | "status" | "transports">,
): { reason: "no_dockerfile" | "missing" | "transport"; message: string; next: string } | null {
  if (server.status === "missing") {
    return {
      reason: "missing",
      message: "The last detection did not find this server in the code.",
      next: "Read the repository again, then try again.",
    };
  }
  // A person can choose a Dockerfile that is not near the server.
  if (!server.dockerfilePath && !server.container?.dockerfiles.length) {
    return {
      reason: "no_dockerfile",
      message:
        "Ratel found no Dockerfile for this server, and it runs a server only from its image.",
      next: "Add a Dockerfile to the folder of the server and push it. Then read the repository again.",
    };
  }
  if (server.transports.length > 0 && server.transports.every((one) => one === "sse")) {
    return {
      reason: "transport",
      message: "This server speaks only the old SSE transport, which Ratel does not run.",
      next: "Add the Streamable HTTP or the stdio transport to the server and push it.",
    };
  }
  return null;
}

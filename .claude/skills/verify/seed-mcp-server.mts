/**
 * Seeds one MCP server, `orders`, in the seeded project for the flow of `verify.sh --mcp-evals`: a
 * linked repository, the server in its code and its link to the server
 * `orders` of the traces. Then it stores the source of the server as GitHub would give it, so the
 * app builds its image: the only part with no GitHub. The data is synthetic. Refuses a database
 * that is not on this machine. Prints the id of the server.
 *
 *   cd web && pnpm exec tsx ../.claude/skills/verify/seed-mcp-server.mts <project-slug>
 */
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import { stableProjectId } from "@/lib/console/seed/replace-project";
import { getDb } from "@/lib/platform/db/client";
import { runServerBuilds } from "@/lib/views/mcp-evals/build";
import { SAMPLE_DOCKERFILE, SAMPLE_SERVER } from "@/lib/views/mcp-evals/tests/sample-server";
import { serverBuildDeps } from "@/lib/views/mcp-evals/wiring";
import { createMcpEvalStore } from "@/lib/views/mcp-evals/store";
import { codeMcpServerLinks, codeMcpServers } from "@/lib/views/repositories/code-mcp-servers/schema";
import type { GitHubApp } from "@/lib/views/repositories/github/port";
import { projectRepositories } from "@/lib/views/repositories/schema";
import { tarGz } from "@/lib/views/sandboxes/tests/support";

const REPOSITORY_ID = 4242;
const SHA = "3f2a9c1".padEnd(40, "0");
const SOURCE = tarGz([
  { name: "acme-orders-3f2a9c1/Dockerfile", body: SAMPLE_DOCKERFILE },
  { name: "acme-orders-3f2a9c1/server.mjs", body: SAMPLE_SERVER },
]);

async function main(): Promise<void> {
  assertLocalDatabase("seed an MCP server");
  const projectId = stableProjectId(LOCAL_ORGANIZATION_ID, process.argv[2] ?? "site-copilot");
  const db = getDb();
  await db.insert(projectRepositories).values({
    projectId,
    repositoryId: REPOSITORY_ID,
    installationId: 1,
    fullName: "acme/orders",
    defaultBranch: "main",
    linkedBy: "verify",
  });
  const server = {
    projectId,
    repositoryId: REPOSITORY_ID,
    language: "typescript" as const,
    framework: "official" as const,
    status: "detected" as const,
    detectedAtSha: SHA,
  };
  const [row] = await db
    .insert(codeMcpServers)
    .values([
      {
        ...server,
        folder: "",
        entryPoint: "server.mjs",
        name: "orders",
        transports: ["http"],
        tools: ["get_order", "refund_order"],
        dockerfilePath: "Dockerfile",
        container: {
          dockerfiles: [
            {
              path: "Dockerfile",
              context: { path: ".", certain: true },
              stages: [{ name: null, port: null }],
            },
          ],
          endpoint: { path: "/mcp", certain: true, file: "server.mjs" },
        },
      },
      {
        ...server,
        folder: "packages/mail",
        entryPoint: "packages/mail/server.mjs",
        name: "mail",
        transports: ["stdio"],
        tools: ["send_mail"],
        dockerfilePath: null,
      },
    ])
    .returning({ id: codeMcpServers.id });
  const serverId = row?.id ?? "";
  await db.insert(codeMcpServerLinks).values({
    serverId,
    projectId,
    serverKey: "orders",
    source: "manual",
    confidence: 1,
  });
  await createMcpEvalStore(db).askBuild(projectId, serverId, SHA, new Date());
  const app = { downloadTarball: async () => SOURCE } as unknown as GitHubApp;
  const { built } = await runServerBuilds(projectId, { ...serverBuildDeps(), app });
  if (built !== 1) throw new Error("the source of the server was not stored");
  process.stdout.write(`${serverId}\n`);
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(`[seed-mcp-server] ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    process.exit(1);
  });

/**
 * Seeds one sandbox, `support-bot`, in the seeded project for the Playground flow of `verify.sh
 * --sandbox`: seven ready versions, one for each kind of name (a branch with its pull request, a
 * pull request with no known branch, a branch, a commit only, a commit with uncommitted changes) and two repeats that only their version
 * id tells apart (a second CI run of the pull request, a second push of the dirty HEAD), and one
 * completed run of the pull request and of the branch, so the Playground has replies to show. The data is synthetic. Refuses a database that
 * is not on this machine. Prints the sandbox name.
 *
 *   cd web && pnpm exec tsx ../.claude/skills/verify/seed-sandbox.mts <project-slug>
 */
import { createHash, randomUUID } from "node:crypto";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import { stableProjectId } from "@/lib/console/seed/replace-project";
import { getDb } from "@/lib/platform/db/client";
import { createDrizzleRunStore } from "@/lib/views/sandboxes/adapters/drizzle-run-store";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import type { VersionOrigin } from "@/lib/views/sandboxes/domain/origin";

const NAME = "support-bot";
const CONFIG = {
  name: NAME,
  input: { example: { message: "Where is my order 42?" } },
  params: { tone: { type: "enum" as const, options: ["formal", "casual"], default: "formal" } },
  tools: { lookup_order: { mode: "simulated" as const } },
};

const PULL_REQUEST: VersionOrigin = {
  branch: "fix/refund-once",
  pullRequest: 123,
  pullRequestTitle: "Never refund an order twice, even when the payment provider retries",
};

/** Oldest first: the newest is the second CI run of the pull request. */
const VERSIONS: Array<{ commit: string; dirty: boolean; origin: VersionOrigin | null }> = [
  { commit: sha("dirty"), dirty: true, origin: null },
  { commit: sha("dirty"), dirty: true, origin: null },
  { commit: sha("plain"), dirty: false, origin: null },
  {
    commit: sha("branch"),
    dirty: false,
    origin: { branch: "feat/faster-order-lookup", pullRequest: null, pullRequestTitle: null },
  },
  {
    commit: sha("fork"),
    dirty: false,
    origin: { branch: null, pullRequest: 118, pullRequestTitle: "Retry the payment webhook" },
  },
  { commit: sha("pull-request"), dirty: false, origin: PULL_REQUEST },
  { commit: sha("pull-request"), dirty: false, origin: PULL_REQUEST },
];

async function main(): Promise<void> {
  assertLocalDatabase("seed a verify sandbox");
  const slug = process.argv[2] ?? "site-copilot";
  const projectId = stableProjectId(LOCAL_ORGANIZATION_ID, slug);
  const db = getDb();
  const versions = createDrizzleVersionStore(db);
  const runs = createDrizzleRunStore(db);
  const ids: string[] = [];
  for (const [index, version] of VERSIONS.entries()) {
    const created = await versions.create(
      {
        projectId,
        apiKeyId: null,
        config: CONFIG,
        image: { digest: `sha256:${sha(`image-${index}`)}${sha("pad").slice(0, 24)}` },
        git: { commit: version.commit, dirty: version.dirty },
        origin: version.origin,
        bundle: { sha256: `${sha(`bundle-${index}`)}${sha("pad").slice(0, 24)}`, bytes: 1024 },
      },
      async () => ({ ok: true }),
    );
    if (!created.ok) throw new Error("the version was refused");
    ids.push(created.version.id);
    // Each version a minute apart, so the newest is the last one. A bare `drizzle-orm` import
    // does not resolve from this folder: the pool of the client runs the SQL.
    await db.$client.query(
      "update sandbox_versions set status = 'ready', created_at = now() - make_interval(mins => $1) where id = $2",
      [VERSIONS.length - index, created.version.id],
    );
  }
  const replies = [
    [ids[6], "Order 42 was refunded once. A second refund is refused."],
    [ids[3], "Order 42 shipped yesterday. It arrives on Friday."],
  ] as const;
  for (const [versionId, reply] of replies) {
    if (!versionId) continue;
    const runId = randomUUID();
    const created = await runs.create(
      {
        id: runId,
        projectId,
        versionId,
        request: {
          v: 1,
          runId,
          input: { message: "Where is my order 42?" },
          params: { tone: "formal" },
          tools: { lookup_order: { mode: "simulated" } },
          fixtures: [],
        },
        tokenHash: sha(`token-${runId}`),
        traceId: sha(`trace-${runId}`).slice(0, 32),
        timeoutS: 60,
        requestedBy: "verify",
      },
      async () => ({ ok: true }),
    );
    if (!created.ok) throw new Error("the run was refused");
    await runs.markStarted(runId, "verify-instance", new Date());
    await runs.finish(
      runId,
      {
        status: "completed",
        response: {
          output: { reply },
          toolCalls: [
            {
              name: "lookup_order",
              args: { id: "42" },
              result: { status: "shipped" },
              mode: "simulated",
            },
          ],
          usage: { inputTokens: 900, outputTokens: 40, costUsd: 0.0031 },
        },
        logs: "answered",
        durationMs: 1400,
      },
      new Date(),
    );
  }
  process.stdout.write(`${NAME}\n`);
}

function sha(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(`[seed-sandbox] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });

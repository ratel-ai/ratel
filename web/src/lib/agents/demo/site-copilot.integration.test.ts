import assert from "node:assert/strict";
import { test } from "node:test";
import { count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { memberCards } from "@/lib/agents/cards/list";
import { createDrizzleCardStore } from "@/lib/agents/cards/store";
import { agentCards, agentMemoryItems, agentMessages, agentThreads } from "@/lib/agents/schema";
import { DEMO_AGENT_QUESTION } from "@/lib/console/onboarding/tour-steps";
import { seedSiteCopilot } from "@/lib/console/seed/site-copilot-seed";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { seedSiteCopilotAgent } from "./site-copilot";

const ORG = LOCAL_ORGANIZATION_ID;

test("the project agent's demo fills Needs you, a chat and Memory from the seeded traces, once on a rerun", async () => {
  const client = await createMigratedPGlite();
  await client.exec(`insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme')`);
  const db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  const anchorMs = Date.parse("2026-12-14T12:00:00Z");
  const { projectId } = await seedSiteCopilot({ organizationId: ORG, turns: 120, anchorMs }, db);

  const input = { projectId, organizationId: ORG, nowMs: anchorMs };
  const first = await seedSiteCopilotAgent(input, db);
  const tables = async () => ({
    threads: (await db.select({ n: count() }).from(agentThreads))[0]?.n,
    messages: (await db.select({ n: count() }).from(agentMessages))[0]?.n,
    cards: (await db.select({ n: count() }).from(agentCards))[0]?.n,
    memory: (await db.select({ n: count() }).from(agentMemoryItems))[0]?.n,
  });
  const once = await tables();
  assert.deepEqual(once, first, "what it reports is what is stored");

  // A member sees the cards in Needs you, the alert proposal first.
  const { cards } = await memberCards(
    createDrizzleCardStore(db),
    projectId,
    "member-1",
    new Date(anchorMs),
  );
  assert.equal(cards.length, 3);
  const alert = cards.find((card) => card.kind === "proposal");
  assert.ok(alert, "the alert proposal on the failing tool");
  assert.equal(alert.action?.operationId, "change_alert");
  assert.match(alert.summary, /^\d+ of \d+ calls of track_material_delivery failed/);
  assert.ok(alert.actions.includes("accept"));

  // The chat answers the tour's example question from the same figures.
  const [chat] = await db
    .select()
    .from(agentThreads)
    .where(eq(agentThreads.title, DEMO_AGENT_QUESTION));
  assert.ok(chat, "the answered chat");
  const answer = await db.select().from(agentMessages).where(eq(agentMessages.threadId, chat.id));
  assert.deepEqual(answer.map((row) => row.author).sort(), ["agent", "human"]);

  // A rerun writes the same rows again, not a second copy.
  await seedSiteCopilotAgent(input, db);
  assert.deepEqual(await tables(), once);

  // Two months on, no call failed in the window: the alert card goes, and nothing is left of it.
  await seedSiteCopilotAgent({ ...input, nowMs: anchorMs + 60 * 86_400_000 }, db);
  const later = await db.select().from(agentCards);
  assert.deepEqual(later.map((card) => card.kind).sort(), ["notification", "notification"]);
  assert.equal((await tables()).threads, once.threads - 1);
  await client.close();
});

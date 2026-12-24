import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { createDrizzleVersionStore } from "../adapters/drizzle-version-store";
import { sandboxVersions } from "../schema";
import {
  bundleInfo,
  CONFIG,
  createSandboxDb,
  IMAGE,
  OTHER_PROJECT_ID,
  PROJECT_ID,
} from "./support";

test("the newest versions can come with the newest ready one of each sandbox", async () => {
  const { db } = await createSandboxDb();
  const versions = createDrizzleVersionStore(db);
  let minute = 0;
  const push = async (name: string, status: "ready" | "failed", projectId = PROJECT_ID) => {
    const created = await versions.create(
      {
        projectId,
        apiKeyId: null,
        config: { ...CONFIG, name },
        image: IMAGE,
        origin: null,
        bundle: bundleInfo(Buffer.from(`${name}${minute}`)),
      },
      async () => ({ ok: true }),
    );
    assert.ok(created.ok);
    const createdAt = new Date(Date.UTC(2026, 0, 1, 0, minute++));
    const { id } = created.version;
    await db.update(sandboxVersions).set({ status, createdAt }).where(eq(sandboxVersions.id, id));
    return id;
  };
  await push("quiet", "ready");
  const quiet = await push("quiet", "ready");
  await push("quiet", "failed");
  await push("elsewhere", "ready", OTHER_PROJECT_ID);
  await push("busy", "ready");
  const busy = [await push("busy", "ready"), await push("busy", "ready")].reverse();

  const ids = async (options?: { newestReadyOfEach: boolean }) =>
    (await versions.list(PROJECT_ID, 2, options)).map(({ id }) => id);
  assert.deepEqual(await ids(), busy);
  assert.deepEqual(await ids({ newestReadyOfEach: true }), [...busy, quiet]);
});

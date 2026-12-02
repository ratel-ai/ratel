import assert from "node:assert/strict";
import { test } from "node:test";
import type { SandboxVersion } from "./domain/version";
import { pushPipelineDeps } from "./push-api-deps";

/**
 * The push pipeline of an in-process push (the build job of Ratel Cloud's builder) runs outside a
 * request. Its `onUploaded` must not ask for a drain after the response (`after()` throws there):
 * the scheduler drains the queued image job.
 */
const VERSION = {
  id: "22222222-2222-4222-8222-222222222222",
  projectId: "11111111-1111-4111-8111-111111111111",
  git: null,
  bundle: { sha256: "a".repeat(64), bytes: 10 },
} as SandboxVersion;

test("an in-process push queues the image job outside a request scope, with no after-response drain", async () => {
  const queued: unknown[] = [];
  const events: string[] = [];
  const deps = pushPipelineDeps({
    enqueueJob: (async (job: unknown) => {
      queued.push(job);
      return { id: "job-1" };
    }) as never,
    trackServerEvent: (async (event: string) => {
      events.push(event);
    }) as never,
  });
  await deps.onUploaded(VERSION);
  assert.deepEqual(queued, [
    {
      projectId: VERSION.projectId,
      kind: "sandbox_image_build",
      payload: { versionId: VERSION.id },
    },
  ]);
  assert.deepEqual(events, ["sandbox_version_pushed"]);
});

test("a push through the API asks for its drain after the response", async () => {
  const drained: string[] = [];
  const deps = pushPipelineDeps({
    enqueueJob: (async () => ({ id: "job-1" })) as never,
    trackServerEvent: (async () => {}) as never,
    drain: (projectId) => drained.push(projectId),
  });
  await deps.onUploaded(VERSION);
  assert.deepEqual(drained, [VERSION.projectId]);
});

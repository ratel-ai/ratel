"use server";

import { randomBytes } from "node:crypto";
import {
  sendTestTrace,
  TEST_TRACE_KEY_NAME,
  type TestTraceResult,
} from "@/lib/console/onboarding/test-trace";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { generateApiKey } from "@/lib/platform/api-keys";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import { presetScopes } from "@/lib/platform/api-keys/scopes";
import { BASE_URL } from "@/lib/platform/app-config";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { createApiKey, revokeApiKey } from "@/lib/platform/projects/queries";
import { supportSessionActingAs } from "@/lib/platform/support-session";
import { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/support-session-policy";
import { ownDataArrived } from "@/lib/views/home/first-data";

const logger = getLogger("overview/setup");

/**
 * The traces card's "Send a test": one model-call span to `${BASE_URL}/v1/traces`, over
 * HTTP, with an ingest-only key that lives for this request only (lib/console/onboarding/test-trace.ts).
 */
export async function sendTestTraceAction(projectId: string): Promise<TestTraceResult> {
  if (!isDbConfigured()) return { ok: false, message: "Database not connected." };
  const scope = typeof projectId === "string" ? await findProjectScope(projectId) : null;
  if (!scope) return { ok: false, message: "Project not found." };
  if (await supportSessionActingAs()) {
    return { ok: false, message: SUPPORT_SESSION_RESTRICTED_MESSAGE };
  }
  const { project } = scope;
  const scopes = presetScopes("ingest");
  try {
    return await sendTestTrace({
      endpoint: `${BASE_URL}/v1/traces`,
      serviceName: project.slug,
      now: () => new Date(),
      ids: () => ({
        traceId: randomBytes(16).toString("hex"),
        spanId: randomBytes(8).toString("hex"),
      }),
      issueKey: async (expiresAt) => {
        const generated = generateApiKey(apiKeyPolicy(scopes).kind);
        const created = await createApiKey({
          projectId: project.id,
          name: TEST_TRACE_KEY_NAME,
          keyHash: generated.hash,
          keyPrefix: generated.prefix,
          expiresAt,
          scopes: [...scopes],
        });
        return { id: created.id, plaintext: generated.plaintext };
      },
      revokeKey: (id) => revokeApiKey(id),
      fetch: (url, init) => fetch(url, init),
    });
  } catch (err) {
    logger.error({ err, project_id: project.id }, "test trace failed");
    return { ok: false, message: "The test trace failed on this server. Try again." };
  }
}

/** What the traces card polls: whether data of the project's own agent is in, and not only a test. */
export async function firstDataArrivedAction(projectId: string): Promise<{ arrived: boolean }> {
  if (!isDbConfigured()) return { arrived: false };
  const scope = typeof projectId === "string" ? await findProjectScope(projectId) : null;
  if (!scope) return { arrived: false };
  try {
    return { arrived: await ownDataArrived(scope.project.id) };
  } catch (err) {
    logger.warn({ err, project_id: scope.project.id }, "first data read failed");
    return { arrived: false };
  }
}

import assert from "node:assert/strict";
import { test } from "node:test";
import { resetConfigForTests } from "@/config";
import { mcpOrigin } from "@/lib/mcp/public-origin";
import { defaultConsoleLink, personStepOf } from "./person-steps";

/**
 * A dead end hands a person a console link. On the Cloud composition that link must open Cloud's
 * console: the public origin the deployment is configured with, the same one MCP clients connect
 * to, never the container's own address or a localhost default.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const CLOUD_ORIGIN = "https://cloud.ratel.sh";
const KEYS = ["RATEL_COMPOSITION", "APP_PUBLIC_URL", "APP_ENV"] as const;

function withEnv<T>(values: Partial<Record<(typeof KEYS)[number], string>>, run: () => T): T {
  const previous = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) {
    const value = values[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetConfigForTests();
  try {
    return run();
  } finally {
    for (const key of KEYS) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetConfigForTests();
  }
}

const deadEnds = [
  { reason: "missing_secrets", sandbox: "support-demo", secrets: ["OPENAI_API_KEY"] },
  { reason: "no_ready_version" },
  { reason: "no_content_access" },
];

test("on the Cloud composition, each dead end links Cloud's console, the origin MCP clients reach", () => {
  withEnv(
    { RATEL_COMPOSITION: "cloud", APP_PUBLIC_URL: `${CLOUD_ORIGIN}/`, APP_ENV: "production" },
    () => {
      const reached = mcpOrigin(new Request("http://10.0.1.7:3000/api/mcp", { method: "POST" }));
      assert.equal(reached, CLOUD_ORIGIN);
      for (const refusal of deadEnds) {
        const step = personStepOf(refusal, PROJECT, defaultConsoleLink);
        assert.ok(step?.consoleUrl, refusal.reason);
        const url = new URL(step.consoleUrl);
        assert.equal(url.origin, reached, refusal.reason);
        assert.ok(url.pathname.includes(PROJECT), refusal.reason);
      }
    },
  );
});

test("a deployment without a public origin names the page and links nothing", () => {
  withEnv({ RATEL_COMPOSITION: "cloud", APP_ENV: "production" }, () => {
    const step = personStepOf({ reason: "no_ready_version" }, PROJECT, defaultConsoleLink);
    assert.ok(step?.personStep);
    assert.equal(step.consoleUrl, null);
  });
});

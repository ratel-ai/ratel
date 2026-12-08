import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { CoreFlag } from "@/lib/contracts/feature-flags";
import type { FeatureFlagDeps } from "@/lib/platform/experimental-features";
import { SESSION_ISSUE_WAITS_FLAG, sessionIssueWaitsEnabled } from "./gate";
import { type StoreSessionIssuesInput, storeSessionIssuesWhenEnabled } from "./store";
import { WAITS } from "./waits";

/**
 * `sessionIssueWaits`: off by default and off when it cannot be read, so every
 * tool's speed is judged as before. On, the page, the summary, the stored
 * issues and `get_session_issues` leave the same tools out.
 */

const ORGANIZATION = { id: "org_session_issue_waits" };

const configured = (flags: Partial<Record<CoreFlag, boolean>>): Partial<FeatureFlagDeps> => ({
  config: resolveConfig({ override: { flags } }),
  edition: "Ratel",
  port: undefined,
});

const INPUT: StoreSessionIssuesInput = {
  projectId: "11111111-1111-4111-8111-111111111111",
  runId: "run-1",
  window: { start: new Date(0), end: new Date(1) },
  windowDays: 7,
  now: new Date(1),
};

test("the switch is off unless set, off without an organization, and off when it cannot be read", async () => {
  assert.equal(SESSION_ISSUE_WAITS_FLAG, "sessionIssueWaits");
  assert.equal(await sessionIssueWaitsEnabled(ORGANIZATION, configured({})), false);
  assert.equal(
    await sessionIssueWaitsEnabled(ORGANIZATION, configured({ sessionIssueWaits: true })),
    true,
  );
  assert.equal(
    await sessionIssueWaitsEnabled(null, configured({ sessionIssueWaits: true })),
    false,
  );
  const failing: Partial<FeatureFlagDeps> = {
    config: resolveConfig(),
    edition: "Ratel",
    port: {
      enabled: async () => {
        throw new Error("flags are down");
      },
    },
  };
  assert.equal(await sessionIssueWaitsEnabled(ORGANIZATION, failing), false, "fail closed");
});

test("the store step reads the window as the page does: with the switch on it leaves the same tools out", async () => {
  const inputs: StoreSessionIssuesInput[] = [];
  const store = async (input: StoreSessionIssuesInput) => {
    inputs.push(input);
    return { issues: 0, opened: 0, resolved: 0, capped: false };
  };
  const enabled = async () => true;
  await storeSessionIssuesWhenEnabled(ORGANIZATION, INPUT, { enabled, store });
  await storeSessionIssuesWhenEnabled(ORGANIZATION, INPUT, {
    enabled,
    store,
    skipWaits: async () => false,
  });
  await storeSessionIssuesWhenEnabled(ORGANIZATION, INPUT, {
    enabled,
    store,
    skipWaits: async () => true,
  });
  // Off, the input is passed on untouched.
  assert.deepEqual(inputs, [INPUT, INPUT, { ...INPUT, skipWaits: true }]);
});

test("a tool that waits is one Agent health's slow-tool rule leaves out: by its name, or by the shape of its calls", () => {
  const check = WAITS.check!;
  assert.equal(check("wait_for_reply", []), true);
  assert.equal(check("AskUserQuestion", [900]), true);
  assert.equal(check("lookup_order", [200, 300, 250, 400]), false);
  // A typical call over 30 s with a tail ten times as long: someone answering.
  assert.equal(check("review_step", [...Array(19).fill(40_000), 900_000, 950_000]), true);
});

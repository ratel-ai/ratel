import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { CoreFlag, FlagSubject } from "@/lib/contracts/feature-flags";
import type { FeatureFlagDeps } from "@/lib/platform/experimental-features";
import { computeSeams } from "@/lib/readings/trace-signals/signals/compute-job";
import { PROVEN_FIXES_FLAG, provenFixesEnabled, sessionFixesEnabled } from "@/lib/views/fixes/gate";
import { computeSeamFills, fillComputeSeams, sessionIssuesRegistration } from "./register";
import { sessionIssuesStoreEnabled, storeSessionIssuesWhenEnabled } from "./store";

/**
 * `provenFixes` where there is no signed-in person: the signal run's store step and the Fixes
 * source read it for the project's organization. Off by default, off when it cannot be read,
 * and the session issues are stored and read only where Session issues itself is on too, so
 * the store and Fixes never run ahead of the page.
 */

const ORGANIZATION = { id: "org_session_issues" };
const NOTHING_SET = resolveConfig();

/** An edition's flags port that is on for the flags in `on`. */
function port(
  on: readonly CoreFlag[],
  asked: [CoreFlag, FlagSubject][] = [],
): Partial<FeatureFlagDeps> {
  return {
    config: NOTHING_SET,
    edition: "Ratel",
    port: {
      enabled: async (key, subject) => {
        asked.push([key, subject]);
        return on.includes(key);
      },
    },
  };
}

/** No flags port: the deployment's configuration alone decides. */
const configured = (flags: Partial<Record<CoreFlag, boolean>>): Partial<FeatureFlagDeps> => ({
  config: resolveConfig({ override: { flags } }),
  edition: "Ratel",
  port: undefined,
});

const INPUT = {
  projectId: "11111111-1111-4111-8111-111111111111",
  runId: "run-1",
  window: { start: new Date(0), end: new Date(1) },
  windowDays: 7,
  now: new Date(1),
};

test("nothing set: proven fixes and the session fixes are off", async () => {
  assert.equal(PROVEN_FIXES_FLAG, "provenFixes");
  assert.equal(NOTHING_SET.flags.provenFixes, undefined);
  assert.equal(await provenFixesEnabled(ORGANIZATION, configured({})), false);
  assert.equal(await sessionFixesEnabled(ORGANIZATION, configured({})), false);
});

test("the deployment's switch turns proven fixes on; the session fixes need Session issues on as well", async () => {
  assert.equal(await provenFixesEnabled(ORGANIZATION, configured({ provenFixes: true })), true);
  assert.equal(await sessionFixesEnabled(ORGANIZATION, configured({ provenFixes: true })), false);
  assert.equal(
    await sessionFixesEnabled(ORGANIZATION, configured({ healthSessionIssues: true })),
    false,
    "Session issues alone stores nothing",
  );
  assert.equal(
    await sessionFixesEnabled(
      ORGANIZATION,
      configured({ provenFixes: true, healthSessionIssues: true }),
    ),
    true,
  );
});

test("with an edition's flags port, its answer for the organization decides, a forced value comes first, and a failure is off", async () => {
  const asked: [CoreFlag, FlagSubject][] = [];
  assert.equal(await provenFixesEnabled(ORGANIZATION, port(["provenFixes"], asked)), true);
  assert.deepEqual(asked, [["provenFixes", { organizationId: ORGANIZATION.id }]]);
  assert.equal(await provenFixesEnabled(ORGANIZATION, port([])), false);
  assert.equal(await sessionFixesEnabled(ORGANIZATION, port(["provenFixes"])), false);
  assert.equal(
    await sessionFixesEnabled(ORGANIZATION, port(["provenFixes", "healthSessionIssues"])),
    true,
  );
  const forcedOff = {
    ...port(["provenFixes"]),
    config: resolveConfig({ override: { flags: { provenFixes: false } } }),
  };
  assert.equal(await provenFixesEnabled(ORGANIZATION, forcedOff), false);
  const failing: Partial<FeatureFlagDeps> = {
    config: NOTHING_SET,
    edition: "Ratel",
    port: {
      enabled: async () => {
        throw new Error("the flags service is down");
      },
    },
  };
  assert.equal(await provenFixesEnabled(ORGANIZATION, failing), false, "fail closed");
  assert.equal(await sessionFixesEnabled(ORGANIZATION, failing), false, "fail closed");
});

test("the store step behind the switch: off or with no organization, nothing is read or written", async () => {
  let stored = 0;
  const store = async () => {
    stored += 1;
    return { issues: 0, opened: 0, resolved: 0, capped: false };
  };
  const off = (organization: { id: string } | null | undefined) =>
    sessionIssuesStoreEnabled(organization, (org) => sessionFixesEnabled(org, configured({})));
  const on = (organization: { id: string } | null | undefined) =>
    sessionIssuesStoreEnabled(organization, (org) =>
      sessionFixesEnabled(org, configured({ provenFixes: true, healthSessionIssues: true })),
    );
  assert.equal(
    await storeSessionIssuesWhenEnabled(ORGANIZATION, INPUT, { enabled: off, store }),
    null,
  );
  // No organization is off even with the switch on: nothing to decide it for.
  assert.equal(await storeSessionIssuesWhenEnabled(null, INPUT, { enabled: on, store }), null);
  assert.equal(stored, 0);
  assert.deepEqual(
    await storeSessionIssuesWhenEnabled(ORGANIZATION, INPUT, { enabled: on, store }),
    { issues: 0, opened: 0, resolved: 0, capped: false },
  );
  assert.equal(stored, 1);
});

test("the registration adds no job and fills the signal run's store seam", () => {
  assert.deepEqual(sessionIssuesRegistration, {});
  const seams: typeof computeSeams = {};
  fillComputeSeams(seams);
  assert.equal(seams.storeSessionIssues, computeSeamFills.storeSessionIssues);
  // Loading the module filled the run's own seams.
  assert.equal(computeSeams.storeSessionIssues, computeSeamFills.storeSessionIssues);
});

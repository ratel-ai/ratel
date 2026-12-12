import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  overviewSetupEnabled,
  overviewSetupOrganizationIds,
} from "@/lib/views/overview-layout/setup-gate";

const subject = { organizationId: "o1", projectId: "p1", actor: "u1" };

test("the Overview setup is off by default", async () => {
  assert.equal(
    await overviewSetupEnabled(subject, { config: resolveConfig(), port: undefined }),
    false,
  );
});

test("FF_OVERVIEW_SETUP turns it on", async () => {
  const on = resolveConfig({ env: { FF_OVERVIEW_SETUP: "1" } });
  assert.equal(await overviewSetupEnabled(subject, { config: on, port: undefined }), true);
});

test("with the edition's flags port, the edition decides the switch for the subject", async () => {
  const asked: unknown[] = [];
  const port = {
    enabled: async (flag: string, who: unknown) => {
      asked.push([flag, who]);
      return true;
    },
  };
  assert.equal(await overviewSetupEnabled(subject, { config: resolveConfig(), port }), true);
  assert.deepEqual(asked, [["overviewSetup", subject]]);
});

test("the organizations with the setup: the switch, per organization", async () => {
  const organizations = [{ id: "o1" }, { id: "o2" }];
  assert.deepEqual(
    await overviewSetupOrganizationIds(organizations, {
      config: resolveConfig(),
      port: undefined,
    }),
    [],
  );
  const port = {
    enabled: async (flag: string, who: { organizationId?: string }) =>
      flag === "overviewSetup" && who.organizationId === "o2",
  };
  assert.deepEqual(
    await overviewSetupOrganizationIds(organizations, { config: resolveConfig(), port }),
    ["o2"],
  );
});

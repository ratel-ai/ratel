import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  consoleRevampEnabled,
  consoleRevampOrganizationIds,
  revampForOrganization,
} from "@/lib/console/revamp-gate";

const subject = { organizationId: "o1", projectId: "p1", actor: "u1" };

test("the console revamp is off by default", async () => {
  assert.equal(
    await consoleRevampEnabled(subject, { config: resolveConfig(), port: undefined }),
    false,
  );
});

test("FF_CONSOLE_REVAMP turns it on for the whole deployment", async () => {
  const on = resolveConfig({ env: { FF_CONSOLE_REVAMP: "1" } });
  assert.equal(await consoleRevampEnabled(subject, { config: on, port: undefined }), true);
});

test("with the edition's flags port, the edition decides it for the subject", async () => {
  const asked: unknown[] = [];
  const port = {
    enabled: async (flag: string, who: unknown) => {
      asked.push([flag, who]);
      return true;
    },
  };
  assert.equal(await consoleRevampEnabled(subject, { config: resolveConfig(), port }), true);
  assert.deepEqual(asked, [["consoleRevamp", subject]]);
});

test("the organizations with the revamp, per organization", async () => {
  const organizations = [{ id: "o1" }, { id: "o2" }];
  assert.deepEqual(
    await consoleRevampOrganizationIds(organizations, {
      config: resolveConfig(),
      port: undefined,
    }),
    [],
  );
  const port = {
    enabled: async (flag: string, who: { organizationId?: string }) =>
      flag === "consoleRevamp" && who.organizationId === "o2",
  };
  assert.deepEqual(
    await consoleRevampOrganizationIds(organizations, { config: resolveConfig(), port }),
    ["o2"],
  );
});

test("a page reads the revamp for its organization, and a failed decision leaves it off", async () => {
  const config = resolveConfig();
  const port = {
    enabled: async (_flag: string, who: { organizationId?: string }) => who.organizationId === "o2",
  };
  assert.equal(await revampForOrganization("o2", { config, port }), true);
  assert.equal(await revampForOrganization("o1", { config, port }), false);
  const failing = {
    enabled: async () => {
      throw new Error("flags are down");
    },
  };
  assert.equal(await revampForOrganization("o2", { config, port: failing }), false);
});

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { resetConfigForTests } from "@/config";
import { isSelfTelemetryProject } from "./self-telemetry";

afterEach(() => {
  delete process.env.RATEL_SELF_TELEMETRY_PROJECT_ID;
  resetConfigForTests();
});

test("only the named self-telemetry project is the self-telemetry project", () => {
  process.env.RATEL_SELF_TELEMETRY_PROJECT_ID = "own-project";
  resetConfigForTests();
  assert.equal(isSelfTelemetryProject("own-project"), true);
  assert.equal(isSelfTelemetryProject("customer-project"), false);
  assert.equal(isSelfTelemetryProject(null), false);
  assert.equal(isSelfTelemetryProject(undefined), false);
});

test("with no project named, no project is the self-telemetry project", () => {
  resetConfigForTests();
  assert.equal(isSelfTelemetryProject("own-project"), false);
  assert.equal(isSelfTelemetryProject(""), false);
});

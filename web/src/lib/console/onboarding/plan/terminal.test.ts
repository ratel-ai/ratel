import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalCommand } from "./terminal";

const TARGET = {
  ratelUrl: "https://ratel.example.com/",
  endpoint: "https://ratel.example.com/v1/traces",
  serviceName: "support",
};

test("the terminal's command connects the folder with a code, and never with an unsafe one", () => {
  assert.equal(
    terminalCommand({ ...TARGET, connectCode: "AB12-CD34" }),
    "npx @ratel-ai/cli connect --code AB12-CD34 --url https://ratel.example.com",
  );
  for (const connectCode of [undefined, "a; rm -rf /"]) {
    const command = terminalCommand({ ...TARGET, connectCode });
    assert.match(command, /OTEL_EXPORTER_OTLP_ENDPOINT/);
    assert.doesNotMatch(command, /rm -rf|--code/);
  }
});

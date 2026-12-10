import assert from "node:assert/strict";
import { test } from "node:test";
import { connectCommands } from "./commands";

test("the two ways to use a connect code: the CLI and init.sh, both against this install", () => {
  assert.deepEqual(connectCommands("https://ratel.example.com/", "RC-7K2M9QXA"), {
    cli: "npx @ratel-ai/cli connect RC-7K2M9QXA --url https://ratel.example.com",
    sh: "curl -fsSL https://ratel.example.com/init.sh | sh -s -- RC-7K2M9QXA",
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { sandboxNameOf, sourceBuildConfig } from "./config";

const AGENT = {
  name: "Support",
  folder: "agents/support",
  dockerfilePath: "agents/support/Dockerfile",
  configPath: "agents/support/ratel.yaml",
};

test("the Dockerfile and the context of ratel.yaml become paths from the repository root", () => {
  const text =
    "name: support\ninput: { example: {} }\nimage: { dockerfile: docker/Dockerfile, context: . }\n";
  const result = sourceBuildConfig(AGENT, text);
  assert.ok(result.ok);
  assert.deepEqual(result.config.image, {
    dockerfile: "agents/support/docker/Dockerfile",
    context: "agents/support",
  });
});

test("an agent at the repository root builds from the root", () => {
  const result = sourceBuildConfig(
    { ...AGENT, folder: "", dockerfilePath: "Dockerfile", configPath: null },
    null,
  );
  assert.ok(result.ok);
  assert.deepEqual(result.config.image, { dockerfile: "Dockerfile", context: "." });
});

test("an image ref, a YAML error and a wrong field each refuse with the path of ratel.yaml", () => {
  const ref = sourceBuildConfig(
    AGENT,
    "name: support\ninput: { example: {} }\nimage: { ref: a/b:1 }\n",
  );
  assert.ok(!ref.ok && /image.ref/.test(ref.reason));
  const broken = sourceBuildConfig(AGENT, "name: [\n");
  assert.ok(!broken.ok && /not valid YAML/.test(broken.reason));
  const wrong = sourceBuildConfig(AGENT, "name: Not A Name\ninput: { example: {} }\n");
  assert.ok(!wrong.ok && /^agents\/support\/ratel.yaml: name/.test(wrong.reason));
});

test("the sandbox name of an agent follows the rule of ratel.yaml", () => {
  assert.equal(sandboxNameOf("Support Agent"), "support-agent");
  assert.equal(sandboxNameOf("--"), "agent");
  assert.match(sandboxNameOf("x".repeat(100)), /^[a-z0-9][a-z0-9-]{0,62}$/);
});

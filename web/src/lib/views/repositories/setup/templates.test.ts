import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SETUP_PROMPT_TEMPLATE, setupPromptFor, WORKFLOW_TEMPLATE, workflowFor } from "./templates";

const fixture = (name: string) =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

test("the workflow is the SDK template, as ratel-sdk ships it", () => {
  assert.equal(WORKFLOW_TEMPLATE, fixture("ratel.yml"));
});

test("the setup prompt is the SDK template, as ratel-sdk ships it", () => {
  assert.equal(SETUP_PROMPT_TEMPLATE, fixture("setup-prompt.md"));
});

test("workflowFor runs the default-branch jobs on the given default branch", () => {
  assert.match(workflowFor("ratel.yaml", "develop"), /^ {4}branches: \[develop\]$/m);
  assert.match(workflowFor("ratel.yaml"), /^ {4}branches: \[main\]$/m);
});

test("workflowFor puts the path of ratel.yaml in RATEL_CONFIG and changes nothing else", () => {
  const workflow = workflowFor("agents/support/ratel.yaml");
  assert.match(workflow, /^ {2}RATEL_CONFIG: agents\/support\/ratel\.yaml$/m);
  assert.equal(workflow.replace("agents/support/ratel.yaml", "ratel.yaml"), WORKFLOW_TEMPLATE);
  assert.match(workflowFor("a b: c/ratel.yaml"), /^ {2}RATEL_CONFIG: "a b: c\/ratel\.yaml"$/m);
});

test("the workflow pushes on pull requests and main, and compares the evals on main", () => {
  assert.match(WORKFLOW_TEMPLATE, /npx @ratel-ai\/cli push --ci --json -f "\$RATEL_CONFIG"/);
  assert.match(
    WORKFLOW_TEMPLATE,
    /npx @ratel-ai\/cli eval run --version "\$RATEL_VERSION" --compare-baseline -f "\$RATEL_CONFIG"/,
  );
  assert.match(WORKFLOW_TEMPLATE, /RATEL_API_KEY: \$\{\{ secrets\.RATEL_API_KEY \}\}/);
});

test("setupPromptFor fills in the agent folder everywhere", () => {
  const prompt = setupPromptFor("agents/support");
  assert.equal(prompt?.includes("{{"), false);
  assert.match(prompt ?? "", /init --ci -f "agents\/support\/ratel\.yaml"/);
  assert.match(prompt ?? "", /run --local -f "agents\/support\/ratel\.yaml"/);
  assert.equal(setupPromptFor("a$(id)"), null);
  assert.equal(setupPromptFor("a$&b"), null);
});

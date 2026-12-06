import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LIFT_RECIPE_STEPS,
  LIFT_RECIPE_TITLE,
  LIFT_SKILL_DESCRIPTION,
  LIFT_SKILL_NAME,
  LIFT_SKILL_PATH,
  liftRecipeSection,
  liftSkillFile,
} from "./lift-recipe";

describe("the lift recipe", () => {
  it("holds each step of ADR 0019, in order", () => {
    const steps = [
      "Ask first.",
      "A factory with injected dependencies.",
      "No side effects at import.",
      "Context functions with the modes.",
      "The eval entry.",
      "Prove it.",
    ];
    const at = steps.map((step) => LIFT_RECIPE_STEPS.indexOf(step));
    assert.ok(at.every((i) => i >= 0));
    assert.deepEqual(
      [...at].sort((a, b) => a - b),
      at,
    );
    for (const name of [
      "serve(",
      "fake(",
      "withRatel(",
      "with_ratel(",
      "ratel doctor",
      "simulated",
    ]) {
      assert.ok(LIFT_RECIPE_STEPS.includes(name), name);
    }
  });

  it("keeps the fakes in the eval entry, with no wrapper of the tools in the agent's code", () => {
    for (const gone of ["ratelTools", "ratel_tools", "fake:", "sandboxTools"]) {
      assert.ok(!LIFT_RECIPE_STEPS.includes(gone), gone);
    }
    assert.match(LIFT_RECIPE_STEPS, /`serve\(createAgent\(deps\), \{ fakes \}\)`/);
  });

  it("is a section of the guide", () => {
    assert.equal(liftRecipeSection(), `## ${LIFT_RECIPE_TITLE}\n\n${LIFT_RECIPE_STEPS}\n`);
  });

  it("renders the skill file from the same source", () => {
    const file = liftSkillFile();
    assert.equal(LIFT_SKILL_PATH, ".claude/skills/ratel-lift/SKILL.md");
    assert.ok(file.startsWith("---\n"));
    const [, frontmatter = "", body = ""] = file.split(/^---$/m);
    assert.ok(frontmatter.includes(`name: ${LIFT_SKILL_NAME}`));
    assert.ok(frontmatter.includes(`description: ${JSON.stringify(LIFT_SKILL_DESCRIPTION)}`));
    assert.ok(body.includes(`# ${LIFT_RECIPE_TITLE}`));
    assert.ok(body.includes(LIFT_RECIPE_STEPS));
  });

  it("never asks for a secret's value", () => {
    assert.ok(LIFT_RECIPE_STEPS.includes("Never ask the person for the value of a secret"));
  });
});

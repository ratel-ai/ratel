import assert from "node:assert/strict";
import { test } from "node:test";
import { setupLanding } from "@/lib/views/repositories/return-to";
import {
  buildPageHref,
  parseChoices,
  parseStep,
  reachableStep,
  sandboxOptions,
  targetHref,
  wizardHref,
  wizardRoot,
  wizardTrail,
} from "./create-wizard";

const AGENT = "0b6f4c2e-9a51-4d1e-8f3a-2c7d5e9b1a00";

test("each step is a URL and the choices ride in the query", () => {
  assert.equal(wizardHref("p1", "repository"), "/project/p1/sandbox-builds/new/repository");
  assert.equal(
    wizardHref("p1", "sandbox", { repo: 7, agent: AGENT }),
    `/project/p1/sandbox-builds/new/sandbox?repo=7&agent=${AGENT}`,
  );
  assert.equal(parseStep("agent"), "agent");
  assert.equal(parseStep("world"), null);
});

test("a reload keeps the choices; malformed values count as not chosen", () => {
  assert.deepEqual(
    parseChoices({ for: "eval", repo: "7", agent: AGENT, path: "image", since: "1700000000000" }),
    {
      goal: "eval",
      repo: 7,
      agent: AGENT,
      path: "image",
      since: 1700000000000,
    },
  );
  assert.deepEqual(parseChoices({ for: "x", repo: "-1", agent: "x';drop", path: "vm" }), {
    goal: "sandbox",
    repo: null,
    agent: null,
    path: null,
    since: null,
  });
});

test("a step without the choices before it goes back to the first missing one", () => {
  const none = parseChoices({});
  assert.equal(reachableStep("build", none), "agent");
  assert.equal(reachableStep("sandbox", { ...none, agent: AGENT }), "agent");
  assert.equal(reachableStep("sandbox", { ...none, repo: 7 }), "agent");
  assert.equal(reachableStep("build", { ...none, repo: 7, agent: AGENT }), "sandbox");
  assert.equal(
    reachableStep("build", {
      goal: "sandbox",
      repo: 7,
      agent: AGENT,
      path: "simulated",
      since: null,
    }),
    "build",
  );
  // The list of everything that Ratel found needs no choice, and neither does the side step.
  assert.equal(reachableStep("agent", none), "agent");
  assert.equal(reachableStep("repository", none), "repository");
});

test("the trail marks the steps and links back to the done ones, for the same goal", () => {
  const choices = parseChoices({ for: "eval", repo: "7", agent: AGENT });
  const trail = wizardTrail("p1", "sandbox", choices);
  assert.deepEqual(
    trail.map((item) => [item.label, item.state]),
    [
      ["Agent or server", "done"],
      ["Sandbox", "current"],
      ["Build", "todo"],
    ],
  );
  assert.equal(trail[0]?.href, "/project/p1/sandbox-builds/new/agent?for=eval");
  assert.equal(trail[1]?.href, null);
  // Adding a repository is a side step: it leads back to the list.
  assert.deepEqual(
    wizardTrail("p1", "repository", choices).map((item) => [item.label, item.state]),
    [
      ["Agent or server", "done"],
      ["Repository", "current"],
    ],
  );
});

test("a chosen server opens its own page, and a chosen agent the Sandbox step", () => {
  const target = { id: AGENT, repositoryId: 7, sandbox: null };
  assert.equal(
    targetHref("p1", { ...target, kind: "mcp_server" }, "eval"),
    `/project/p1/evals/servers/${AGENT}`,
  );
  assert.equal(
    targetHref("p1", { ...target, kind: "agent" }, "eval"),
    `/project/p1/sandbox-builds/new/sandbox?for=eval&repo=7&agent=${AGENT}`,
  );
  const ready = { ...target, kind: "agent" as const, sandbox: "support" };
  assert.equal(targetHref("p1", ready, "eval"), "/project/p1/evals?new=1&sandbox=support");
  assert.match(targetHref("p1", ready, "sandbox"), /new\/sandbox\?repo=7/);
});

test("the build page has its own address", () => {
  assert.equal(buildPageHref("p1", "b 1"), "/project/p1/sandbox-builds/b%201");
});

test("the wizard and the build page never take the address of a sandbox named new or builds (A7-1)", () => {
  for (const href of [wizardRoot("p1"), wizardHref("p1", "repository"), buildPageHref("p1", "b")]) {
    assert.equal(href.startsWith("/project/p1/sandboxes/"), false, href);
  }
});

test("after the GitHub setup callback, the connect of the Repository step lands on that step", () => {
  const landing = setupLanding("p1", 42, wizardHref("p1", "repository"));
  assert.equal(landing, "/project/p1/sandbox-builds/new/repository?installed=42");
});

test("with a builder the Sandbox step offers both paths and keeps the proposed one", () => {
  assert.deepEqual(sandboxOptions("simulated", true), {
    paths: ["simulated", "image"],
    proposed: "simulated",
    disabled: [],
    needsConsent: [],
  });
});

test("with a Ratel Cloud key and the project setting off, Simulated is a choice that needs the setting first", () => {
  assert.deepEqual(sandboxOptions("image", false, true), {
    paths: ["simulated", "image"],
    proposed: "image",
    disabled: [],
    needsConsent: ["simulated"],
  });
  // A builder of its own needs no setting.
  assert.deepEqual(sandboxOptions("simulated", true, true).needsConsent, []);
});

test("without a builder the Sandbox step offers only Your image, and shows Simulated disabled", () => {
  for (const proposed of ["simulated", "image"] as const) {
    assert.deepEqual(sandboxOptions(proposed, false), {
      paths: ["image"],
      proposed: "image",
      disabled: ["simulated"],
      needsConsent: [],
    });
  }
});

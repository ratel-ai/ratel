import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import SandboxLayout from "@/app/(console)/(sandbox-gate)/project/[projectId]/sandboxes/[name]/layout";
import { NewSandbox, NewSandboxSteps } from "@/components/console/sandboxes/NewSandboxDialog";
import { LaneSettings } from "@/components/console/sandboxes/playground/LaneSettings";
import { Reply } from "@/components/console/sandboxes/playground/Reply";
import { SandboxesList } from "@/components/console/sandboxes/SandboxesList";
import { sandboxAddress } from "@/components/console/sandboxes/SandboxHeader";
import { SandboxView } from "@/components/console/sandboxes/SandboxView";
import { underShell } from "@/components/console/traces/tests/traces-page";
import { resolveConfig } from "@/config";
import { consoleNav, flattenNav } from "@/lib/console/navigation";
import { FRAMEWORK_ADAPTERS, OTHER_AGENTS } from "@/lib/views/sandboxes/framework-adapters";
import { PROJECT_ID, render, visibleText } from "@/lib/views/tasks/test-support";
import { sandboxOrganizationIds } from "../gate";
import type { RunRow, SandboxDetailModel, SandboxListModel, VersionRow } from "../page-model";
import type { SandboxSection } from "../paths";
import { sandboxProviderChoices } from "../provider-choices";

const COMMIT = "b1c2d3e4f5a6b1c2d3e4f5a6b1c2d3e4f5a6b1c2";
const NOW = "2026-11-24T10:00:00.000Z";

const version = (over: Partial<VersionRow> = {}): VersionRow => ({
  id: "66666666-6666-4666-8666-666666666666",
  name: "support-demo",
  status: "ready",
  reason: null,
  commit: COMMIT,
  dirty: false,
  origin: null,
  onlyById: false,
  createdAt: NOW,
  buildLog: "> install command 1 (npm install)\n",
  smoke: null,
  spec: {
    inputExample: { message: "Where is my order 7?" },
    params: [
      {
        name: "model",
        type: "enum",
        default: "small",
        description: "The model that answers",
        options: ["small", "large"],
      },
      { name: "temperature", type: "number", default: 0.2, description: null, options: [] },
      {
        name: "strict",
        type: "boolean",
        default: true,
        description: "Refuse unclear asks",
        options: [],
      },
      { name: "persona", type: "string", default: null, description: null, options: [] },
    ],
    tools: [
      { name: "lookup_order", mode: "live" },
      { name: "refund_order", mode: "simulated" },
    ],
    runMode: "http",
    timeoutSeconds: 120,
    network: ["api.openai.com"],
    secrets: ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "SEARCH_KEY"],
  },
  ...over,
});
const run: RunRow = {
  runId: "77777777-7777-4777-8777-777777777777",
  versionId: version().id,
  status: "completed",
  reason: null,
  errorCode: null,
  logs: "agent booted\nrefund_order simulated\n",
  input: { message: "refund it" },
  params: {},
  result: {
    v: 1,
    runId: "77777777-7777-4777-8777-777777777777",
    status: "completed",
    output: "It is refunded.",
    toolCalls: [
      { name: "lookup_order", arguments: { id: "7" }, result: { total: 12 }, source: "real" },
      { name: "refund_order", arguments: { id: "7" }, result: { ok: true }, source: "fake" },
    ],
    usage: { durationMs: 2400, costUsd: 0.0132, inputTokens: 812, outputTokens: 64 },
    traceId: "c".repeat(32),
  },
  traceId: "c".repeat(32),
  createdAt: NOW,
  startedAt: NOW,
  finishedAt: NOW,
};
const SERVER = {
  projectId: PROJECT_ID,
  configured: true,
  problems: [],
  choices: sandboxProviderChoices("oss"),
  canEdit: true,
};
const NOT_CONFIGURED = {
  configured: false,
  problems: [
    { setting: "SANDBOX_PROVIDER", message: "No provider runs sandboxes on this server." },
    { setting: "SANDBOX_SECRETS_KEY", message: "SANDBOX_SECRETS_KEY is not configured." },
  ],
};
const detail = (over: Partial<SandboxDetailModel> = {}): SandboxDetailModel => ({
  ...SERVER,
  name: "support-demo",
  versions: [version()],
  secrets: [],
  undeclared: [],
  runs: [],
  ...over,
});
const html = (
  over: Partial<SandboxDetailModel> = {},
  section: SandboxSection = "playground",
  canSaveCases = true,
) =>
  render(createElement(SandboxView, { model: detail(over), section, canSaveCases, now: NOW }), {
    pathname: `/project/${PROJECT_ID}/sandboxes/support-demo`,
  });
const reply = (canSave = true) =>
  render(
    createElement(Reply, {
      projectId: PROJECT_ID,
      lane: 0,
      showLane: false,
      run,
      version: version(),
      canSave,
    }),
  );
const list = (over: Partial<SandboxListModel> = {}): SandboxListModel => ({
  ...SERVER,
  sandboxes: [
    {
      name: "support-demo",
      href: `/project/${PROJECT_ID}/sandboxes/support-demo`,
      newest: { id: version().id, status: "ready", reason: null, commit: COMMIT },
      versions: 3,
      lastPushAt: NOW,
      lastRunAt: null,
    },
  ],
  projectSecrets: [
    { name: "OPENAI_API_KEY", updatedAt: NOW, declaredBy: ["support-demo"] },
    { name: "SEARCH_KEY", updatedAt: null, declaredBy: ["support-demo"] },
  ],
  ...over,
});
const listHtml = (over: Partial<SandboxListModel> = {}) =>
  render(
    createElement(SandboxesList, {
      model: list(over),
      projectName: "Agent",
      ratelUrl: "https://ratel.example",
      now: NOW,
    }),
    { pathname: `/project/${PROJECT_ID}/sandboxes` },
  );
const steps = (defaultView: "agent" | "human" = "human") =>
  render(
    createElement(NewSandboxSteps, {
      projectId: PROJECT_ID,
      projectName: "Agent",
      ratelUrl: "https://ratel.example",
      defaultView,
    }),
  );
const FULL: Partial<SandboxDetailModel> = {
  versions: [
    version(),
    version({ status: "failed", reason: "install command 1 failed." }),
    version({ status: "preparing", commit: null }),
    version({
      status: "failed",
      reason: "GET /ratel/health did not answer 200 in 60 s.",
      smoke: {
        ok: false,
        error: { code: "no_health", message: "GET /ratel/health did not answer 200 in 60 s." },
        durationMs: 0,
        logs: "agent booted\n",
      },
    }),
  ],
  secrets: [
    { name: "ANTHROPIC_API_KEY", source: "missing", updatedAt: null },
    { name: "OPENAI_API_KEY", source: "sandbox", updatedAt: NOW },
    { name: "SEARCH_KEY", source: "project", updatedAt: NOW },
  ],
  undeclared: [{ name: "OLD_KEY", updatedAt: NOW }],
  runs: [run],
};
const NO_RESULT: Partial<SandboxDetailModel> = {
  runs: [
    {
      ...run,
      status: "timed_out",
      result: null,
      traceId: null,
      reason: "The run had no result before its timeout.",
    },
  ],
};

test("the list is a table of the sandboxes: name, newest version with its status, last push, last run", () => {
  const page = listHtml();
  const text = visibleText(page);
  for (const words of ["Sandboxes", "Name", "Newest version", "Last push", "Last run"]) {
    assert.ok(text.includes(words), words);
  }
  assert.match(text, /support-demo\s+Ready\s+b1c2d3e4f5a6\s+3 versions/);
  assert.match(text, /No run yet/);
  assert.ok(page.includes(`href="/project/${PROJECT_ID}/sandboxes/support-demo"`));
  // The page draws "New sandbox" in its header.
  const newSandbox = createElement(NewSandbox, {
    projectId: PROJECT_ID,
    projectName: "Agent",
    ratelUrl: "https://ratel.example",
  });
  assert.match(visibleText(render(newSandbox)), /New sandbox/);
  assert.match(visibleText(listHtml({ sandboxes: [] })), /No sandbox yet/);
});

test("the list has the project secrets, with the sandboxes that use each name", () => {
  const page = listHtml();
  assert.ok(page.includes('id="project-secrets"'));
  const text = visibleText(page);
  assert.match(text, /Project secrets/);
  assert.match(text, /SEARCH_KEY\s+No project value\s+used by support-demo/);
});

test("the New sandbox dialog explains ratel.yaml, the Dockerfile and ratel push with the real values", () => {
  const page = steps();
  const text = visibleText(page);
  assert.match(text, /ratel\.yaml/);
  assert.match(text, /Dockerfile/);
  assert.match(text, /FROM node/);
  assert.match(text, /ratel push/);
  // The CLI reads RATEL_BASE_URL (with /api/v1). With another name it pushes to its default server.
  assert.match(text, /export RATEL_BASE_URL=https:\/\/ratel\.example\/api\/v1/);
  assert.doesNotMatch(text, /RATEL_URL=/);
  assert.match(text, /a key of Agent/);
  assert.ok(page.includes(`href="/project/${PROJECT_ID}/settings/api-keys"`));
  assert.doesNotMatch(page, /<form|method="post"/i, "it creates nothing");
});

test("the New sandbox dialog opens on Agent: the prompt, and the steps by hand behind Human", () => {
  const page = steps("agent");
  const text = visibleText(page);
  assert.match(page, /aria-label="Who sets it up"/);
  assert.match(text, /Agent\s+Human/);
  assert.match(text, /Copy this prompt for your agent/);
  assert.doesNotMatch(text, /ratel init in the folder/);
  const human = visibleText(steps("human"));
  assert.match(human, /ratel init in the folder/);
  assert.doesNotMatch(human, /Copy this prompt for your agent/);
});

test("the New sandbox dialog hands the setup to a coding agent with a prompt of this project", () => {
  const page = steps("agent");
  const text = visibleText(page);
  assert.match(text, /Copy this prompt for your agent/);
  // The prompt is the tested one, with the address of this server and the project.
  assert.match(
    text,
    /Make the AI agent of this repository a sandbox of the Ratel project (&quot;|")Agent(&quot;|")/,
  );
  assert.match(text, /export RATEL_BASE_URL=https:\/\/ratel\.example\/api\/v1/);
  assert.match(text, /npx @ratel-ai\/cli doctor/);
});

test("the New sandbox dialog starts with ratel init and points to the adapter of each framework", () => {
  const page = steps();
  const text = visibleText(page);
  assert.match(text, /npx @ratel-ai\/cli init/);
  assert.ok(text.indexOf("ratel init") < text.indexOf("ratel push"), "init comes first");
  // The first framework sample is the one the page renders: eve's one auth line.
  assert.match(text, /ratelSandbox\(\)/);
  // Every adapter of the list the setup prompt names too, each to its README.
  for (const framework of [...FRAMEWORK_ADAPTERS, ...OTHER_AGENTS]) {
    assert.ok(text.includes(framework.name), framework.name);
    assert.ok(page.includes(`href="${framework.href}"`), framework.href);
  }
  for (const href of [
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/ts-eve",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/ts-vercel-ai-sdk",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/ts-mastra",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/ts-openai-agents",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/ts-langgraph",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/ts-claude-agent-sdk",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/py-pydantic-ai",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/py-langgraph",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/py-openai-agents",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters/py-claude-agent-sdk",
    "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters",
  ]) {
    assert.ok(page.includes(`href="${href}"`), href);
  }
  // ratel init reads each of them.
  assert.match(
    text,
    /It reads the agent \(eve, Vercel AI SDK, .*Pydantic AI, .*Node\.js or Python\)/,
  );
  // Each adapter link opens outside the console.
  assert.match(page, /target="_blank" rel="noreferrer"/);
  for (const mode of ["simulated", "recorded", "live"]) assert.ok(text.includes(mode), mode);
});

/** A sandbox's layout around a section, as the shell draws it at `pathname` (or outside it). */
const layout = (pathname: string | null, children: ReactNode = null) => {
  const frame = SandboxLayout({ children });
  return render(
    pathname === null ? frame : underShell({ pathname, projectId: PROJECT_ID }, frame),
    { pathname: pathname ?? "/" },
  );
};

test("a sandbox page has the sections Playground, Versions, Secrets and Configuration, each at its address", () => {
  const root = `/project/${PROJECT_ID}/sandboxes/support-demo`;
  // The sandbox's layout draws its header for every section: the name and the tabs, from the address.
  const page = layout(
    `${root}/versions`,
    createElement(SandboxView, {
      model: detail(),
      section: "versions",
      now: NOW,
    }),
  );
  for (const href of [root, `${root}/versions`, `${root}/secrets`, `${root}/configuration`]) {
    assert.ok(page.includes(`href="${href}"`), href);
  }
  const text = visibleText(page);
  assert.ok(
    text.indexOf("Playground") < text.indexOf("Versions") &&
      text.indexOf("Versions") < text.indexOf("Secrets") &&
      text.indexOf("Secrets") < text.indexOf("Configuration"),
  );
  assert.ok(page.includes(`href="/project/${PROJECT_ID}/sandboxes"`), "the crumb to the list");
  assert.match(page, /<h1[^>]*>support-demo<\/h1>/);
  assert.match(page, /aria-current="page"[^>]*>Versions/, "this section selected");
  assert.equal(page.match(/<h1/g)?.length, 1, "the section draws no header of its own");
});

test("outside the shell a sandbox's header holds its name and tabs, unlinked", () => {
  const page = layout(null);
  assert.match(page, /<h1[^>]*><span[^>]*animate-pulse/, "the name waits");
  assert.doesNotMatch(page, /href="\/project\//, "no tab links before the address is known");
  assert.match(visibleText(page), /Playground Pull requests Versions Secrets Configuration/);
});

test("a sandbox's address names its project, its sandbox and its section", () => {
  const root = `/project/${PROJECT_ID}/sandboxes/support-demo`;
  assert.deepEqual(sandboxAddress(root), {
    projectId: PROJECT_ID,
    name: "support-demo",
    section: "playground",
  });
  assert.equal(sandboxAddress(`${root}/pull-requests`)?.section, "pull-requests");
  assert.equal(sandboxAddress(`${root}/unknown`), null);
  assert.equal(sandboxAddress(`/project/${PROJECT_ID}/sandboxes`), null);
  assert.equal(sandboxAddress(undefined), null);
});

test("Versions is one row a version: commit, state, configuration, age, and why it failed", () => {
  const page = html(FULL, "versions");
  const text = visibleText(page);
  for (const words of [
    "Commit Status Configuration Pushed",
    COMMIT.slice(0, 7),
    "Ready",
    "Failed",
    "install command 1 failed.",
    "Preparing",
    "No commit",
    "Smoke check: no_health",
    "http · 2 tools · 4 params",
    "Logs",
  ]) {
    assert.ok(text.includes(words), words);
  }
  assert.ok(
    page.includes(`sandboxes/support-demo/configuration?version=${version().id}`),
    "the configuration of the version",
  );
  assert.ok(!text.includes(version().id), "the full id only as a title");
});

test("the Playground is an empty chat with one composer, the example one click away, and the recent runs", () => {
  const page = html(FULL);
  const text = visibleText(page);
  for (const words of [
    "Playground",
    "Compare",
    "New chat",
    "Where is my order 7?",
    "Message — sent as `message`",
    "Or go on from a recent run",
    "refund it",
  ]) {
    assert.ok(page.includes(words) || text.includes(words), words);
  }
  assert.equal(page.match(/<textarea/g)?.length, 1, "one composer");
});

test("a reply folds its tool calls into one row, then shows the answer, the numbers and the trace", () => {
  const page = reply();
  const text = visibleText(page);
  const order = [
    "Ran 2 tools",
    "lookup_order → refund_order",
    "It is refunded.",
    "Time",
    "2.4 s",
    "Cost",
    "$0.0132",
    "812 in · 64 out",
    "Trace",
    "Run details",
  ];
  const at = order.map((words) => text.indexOf(words));
  assert.ok(!at.includes(-1), `every part is there: ${at}`);
  assert.deepEqual(
    at,
    [...at].sort((left, right) => left - right),
    "the parts are in order",
  );
  assert.ok(page.includes(`href="/project/${PROJECT_ID}/traces/${"c".repeat(32)}"`));
});

test("a lane names the params that differ from the defaults of its version", () => {
  const lane = (params: Record<string, string | boolean>) =>
    visibleText(
      render(
        createElement(LaneSettings, {
          projectId: PROJECT_ID,
          lane: 1,
          showLane: true,
          ready: [version()],
          older: new Set<string>(),
          version: version(),
          params,
          errors: {},
          disabled: false,
          now: NOW,
          onVersion: () => {},
          onParam: () => {},
        }),
      ),
    );
  const defaults = { model: "small", temperature: "0.2", strict: true, persona: "" };
  assert.match(lane(defaults), /^\s*B b1c2d3e\s*$/);
  assert.match(lane({ ...defaults, model: "large" }), /B b1c2d3e model=large/);
  assert.doesNotMatch(lane({ ...defaults, model: "large" }), /temperature=/);
});

test("Configuration groups ratel.yaml into how it runs, what it takes and what it can reach", () => {
  const page = html(FULL, "configuration");
  const text = visibleText(page);
  for (const words of [
    "How it runs",
    "Mode http",
    "Timeout 120 s",
    "What it takes",
    "Input Sent as message",
    "Where is my order 7?",
    "model small | large · default small The model that answers",
    "persona string",
    "What it can reach",
    "Live Calls the real service lookup_order",
    "Simulated Answers without calling anything refund_order",
    "api.openai.com",
  ]) {
    assert.ok(text.includes(words), words);
  }
  // Each secret says where its value comes from, and Secrets is one click away.
  assert.match(text, /ANTHROPIC_API_KEY\s+Missing/);
  assert.match(text, /OPENAI_API_KEY\s+Set for this sandbox/);
  assert.match(text, /SEARCH_KEY\s+From the project/);
  assert.ok(page.includes(`href="/project/${PROJECT_ID}/sandboxes/support-demo/secrets"`));
});

test("Configuration of a version with no params offers the prompt that adds them", () => {
  const text = visibleText(
    html(
      { ...FULL, versions: [version({ spec: { ...version().spec, params: [] } })] },
      "configuration",
    ),
  );
  assert.match(text, /No params yet/);
  assert.match(text, /Copy prompt to add params/);
});

test("Save as eval case shows only when evals is on and the person can write", () => {
  assert.match(visibleText(reply(true)), /Save as eval case/);
  assert.doesNotMatch(visibleText(reply(false)), /Save as eval case/);
});

test("Secrets shows each declared name with its source, the undeclared values and a link to the project secrets", () => {
  const page = html(FULL, "secrets");
  const text = visibleText(page);
  assert.match(text, /ANTHROPIC_API_KEY\s+Missing\s+Set for this sandbox/);
  assert.match(text, /OPENAI_API_KEY\s+Sandbox value/);
  assert.match(text, /SEARCH_KEY\s+Project value\s+set .*Set for this sandbox/);
  assert.match(text, /OLD_KEY\s+Not declared/);
  assert.ok(page.includes(`href="/project/${PROJECT_ID}/sandboxes#project-secrets"`));
});

test("a wrong setting of the server shows in a banner with its name; no provider says not configured", () => {
  const text = visibleText(html(NOT_CONFIGURED));
  assert.match(text, /Sandboxes are not configured/);
  assert.match(text, /SANDBOX_PROVIDER/);
  assert.match(text, /SANDBOX_SECRETS_KEY\s*:\s*SANDBOX_SECRETS_KEY is not configured\./);
  assert.match(visibleText(listHtml(NOT_CONFIGURED)), /not configured/);
  // The three ways to run sandboxes, as equal choices, each by its setting.
  for (const page of [text, visibleText(listHtml(NOT_CONFIGURED))]) {
    assert.match(
      page,
      /RATEL_CLOUD_API_KEY \(Ratel Cloud\): .*BOAT_API_KEY \(Boat\): .*SANDBOX_PROVIDER=local-docker \(Local Docker\): /,
    );
  }
  assert.doesNotMatch(visibleText(listHtml()), /not configured/);
  const keyOnly = visibleText(
    html({ problems: [{ setting: "SANDBOX_SECRETS_KEY", message: "It is not set." }] }),
  );
  assert.match(keyOnly, /A setting of this server is missing/);
});

test("in the Cloud composition the notice not configured lists no choice and names no provider", () => {
  const cloud = { ...NOT_CONFIGURED, choices: sandboxProviderChoices("cloud") };
  for (const page of [html(cloud), listHtml(cloud)]) {
    assert.match(visibleText(page), /Sandboxes are not configured/);
    assert.doesNotMatch(page, /boat/i);
    assert.doesNotMatch(page, /RATEL_CLOUD_API_KEY|Set one of these/);
  }
});

test("no text says Ratel sandbox or Try a version, and none names the provider", () => {
  const pages = {
    list: listHtml(),
    "list not configured": listHtml(NOT_CONFIGURED),
    dialog: steps("human"),
    "dialog agent": steps("agent"),
    ...Object.fromEntries(
      (["playground", "versions", "secrets", "configuration"] as const).flatMap((section) => [
        [section, html(FULL, section)],
        [`${section} no result`, html(NO_RESULT, section)],
        [`${section} not configured`, html(NOT_CONFIGURED, section)],
      ]),
    ),
  };
  for (const [name, page] of Object.entries(pages)) {
    assert.doesNotMatch(visibleText(page), /Ratel sandbox|Try a version/i, name);
    // Only the notice "not configured" names the providers, as the choices of the operator.
    if (!name.includes("not configured")) assert.doesNotMatch(page, /boat/i, name);
  }
});

test("the rail shows Sandboxes with the flag on only, at the list address", async () => {
  const ids = (env: Record<string, string>) =>
    sandboxOrganizationIds([{ id: "org-1" }], {
      config: resolveConfig({ env }),
      port: undefined,
      edition: "Ratel OSS",
    });
  assert.deepEqual(await ids({}), []);
  assert.deepEqual(await ids({ FF_EVALS: "1" }), ["org-1"]);
  const nav = (sandboxPage?: boolean) =>
    consoleNav({ projectId: "p1", additions: [], ...(sandboxPage ? { sandboxPage } : {}) });
  const ofOff = flattenNav(nav()).map((item) => item.id);
  const items = flattenNav(nav(true));
  const ofOn = items.map((item) => item.id);
  assert.ok(!ofOff.includes("sandboxes"));
  assert.deepEqual(
    ofOn.filter((id) => id !== "sandboxes" && id !== "evals"),
    ofOff,
  );
  assert.deepEqual(
    nav(true)
      .find((i) => i.id === "evals")
      ?.children?.map((i) => i.id),
    ["sandboxes"],
  );
  const entry = items.find((item) => item.id === "sandboxes");
  assert.equal(entry?.label, "Sandboxes");
  assert.equal(entry?.href, "/project/p1/sandboxes");
});

test("Versions marks each version of a pull request or another branch, also an older push", () => {
  const origin = { branch: "fix/refund", pullRequest: 123, pullRequestTitle: null };
  const id = (n: number) => `66666666-6666-4666-8666-66666666666${n}`;
  const versions = [
    version({ id: id(1), origin, onlyById: true }),
    version({ id: id(2), origin, onlyById: true }),
    version({
      id: id(3),
      origin: { ...origin, branch: "feat/x", pullRequest: null },
      onlyById: true,
    }),
    version({
      id: id(4),
      commit: "f".repeat(40),
      origin: { ...origin, branch: "main", pullRequest: null },
    }),
  ];
  const text = visibleText(html({ versions }, "versions"));
  assert.equal(text.match(/Pull request #123/g)?.length, 2);
  assert.equal(text.match(/Other branch/g)?.length, 1);
  // The Playground starts on the version that a run by name takes.
  const playground = visibleText(html({ versions }));
  assert.ok(playground.includes("fffffff"), playground);
});

test("Versions names a branch once, on its newest push: an older push is named by its commit", () => {
  const origin = { branch: "fix/refunds", pullRequest: 123, pullRequestTitle: "Fix refunds" };
  const older = `bbbbbbb${COMMIT.slice(7)}`;
  const versions = [
    version({ origin }),
    version({ id: "77777777-7777-4777-8777-777777777777", commit: older, origin }),
  ];
  const page = html({ versions }, "versions");
  const text = visibleText(page);
  assert.equal(text.split("fix/refunds").length - 1, 1, "the branch shows once");
  assert.ok(text.includes("bbbbbbb"), "the older push shows its commit");
  assert.ok(!/\bnewest\b/.test(text), "no newest tag");
  assert.ok(page.includes("bbbbbbb · version 77777777"), "its tooltip keeps the origin");
});

test("a version is named by its branch and pull request number, then its commit, in the Playground and Versions", () => {
  const origin = { branch: "fix/refunds", pullRequest: 123, pullRequestTitle: "Fix refunds" };
  const versions = [version({ origin }), version({ id: "77777777-7777-4777-8777-777777777777" })];
  for (const section of ["playground", "versions"] as const) {
    const text = visibleText(html({ versions }, section));
    assert.ok(text.includes("fix/refunds"), `${section}: names the branch`);
    assert.ok(text.includes("#123"), `${section}: names the pull request`);
    assert.ok(
      !text.includes("Fix refunds"),
      `${section}: keeps the pull request title in the tooltip`,
    );
    assert.ok(text.includes(COMMIT.slice(0, 7)), `${section}: keeps the commit`);
  }
});

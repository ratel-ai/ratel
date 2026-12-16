import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ActivePromptCatalog,
  activePromptOf,
  type FailedRun,
  liveVersionAt,
  type TimelineVersion,
} from "./active";

const T = (iso: string) => new Date(iso);

const SUPPORT: TimelineVersion[] = [
  { version: 1, status: "draft", text: "v1", createdAt: T("2026-12-01T00:00:00Z") },
  { version: 2, status: "published", text: "v2", createdAt: T("2026-12-02T00:00:00Z") },
  { version: 3, status: "published", text: "v3", createdAt: T("2026-12-05T00:00:00Z") },
];

const catalog: ActivePromptCatalog = {
  prompts: [
    { id: "p-support", name: "support-agent", timeline: SUPPORT },
    {
      id: "p-triage",
      name: "triage",
      timeline: [
        { version: 1, status: "published", text: "t1", createdAt: T("2026-12-01T00:00:00Z") },
      ],
    },
  ],
  code: [
    {
      codeAgentId: "a-billing",
      agentKey: "billing",
      prompts: [{ name: "SYSTEM", text: "You bill." }],
      version: "abc1234",
    },
  ],
};

function run(overrides: Partial<FailedRun> = {}): FailedRun {
  return {
    traceId: "t1",
    at: T("2026-12-03T00:00:00Z"),
    agentKey: "support-agent",
    prompt: null,
    matched: null,
    error: "boom",
    ...overrides,
  };
}

test("the live version at a time is the last version written before it, when it was published", () => {
  assert.equal(liveVersionAt(SUPPORT, T("2026-12-01T12:00:00Z")), null);
  assert.equal(liveVersionAt(SUPPORT, T("2026-12-03T00:00:00Z"))?.version, 2);
  assert.equal(liveVersionAt(SUPPORT, T("2026-12-06T00:00:00Z"))?.version, 3);
  assert.equal(liveVersionAt(SUPPORT, T("2026-11-01T00:00:00Z")), null);
});

test("a run that names its prompt and version through the SDK is verified by the SDK", () => {
  const active = activePromptOf(
    run({ agentKey: null, prompt: { name: "support-agent", version: 2, source: "platform" } }),
    catalog,
  );
  assert.deepEqual(active, {
    kind: "catalog",
    promptId: "p-support",
    name: "support-agent",
    version: 2,
    text: "v2",
    source: "sdk",
  });
});

test("a run that read the code's fallback did not run the platform prompt", () => {
  assert.equal(
    activePromptOf(
      run({ prompt: { name: "support-agent", version: null, source: "fallback" } }),
      catalog,
    ),
    null,
  );
});

test("a run that names only its prompt gets the version live at its time, unverified", () => {
  const active = activePromptOf(
    run({ agentKey: null, prompt: { name: "support-agent", version: null, source: null } }),
    catalog,
  );
  assert.equal(active?.kind === "catalog" && active.version, 2);
  assert.equal(active?.source, "live_at_time");
});

test("without attributes, the catalog prompt named as the run's agent is the active one, unverified", () => {
  const active = activePromptOf(run({ at: T("2026-12-06T00:00:00Z") }), catalog);
  assert.equal(active?.kind === "catalog" && active.version, 3);
  assert.equal(active?.source, "live_at_time");
  // Before any version was live: no active prompt.
  assert.equal(activePromptOf(run({ at: T("2026-12-01T06:00:00Z") }), catalog), null);
});

test("a code agent's one prompt is the active prompt of its runs", () => {
  const active = activePromptOf(run({ agentKey: "billing" }), catalog);
  assert.deepEqual(active, {
    kind: "code",
    codeAgentId: "a-billing",
    name: "SYSTEM",
    version: "abc1234",
    text: "You bill.",
    source: "live_at_time",
  });
  // Two prompts in the agent: which one ran is not known.
  const two = {
    ...catalog,
    code: [
      { ...catalog.code[0]!, prompts: [...catalog.code[0]!.prompts, { name: "B", text: "b" }] },
    ],
  };
  assert.equal(activePromptOf(run({ agentKey: "billing" }), two), null);
});

test("an unknown agent is matched only when one prompt was live in the project", () => {
  assert.equal(activePromptOf(run({ agentKey: "other" }), catalog), null);
  const single: ActivePromptCatalog = { prompts: [catalog.prompts[1]!], code: [] };
  const active = activePromptOf(run({ agentKey: null }), single);
  assert.equal(active?.kind === "catalog" && active.name, "triage");
  assert.equal(active?.source, "live_at_time");
});

test("without the SDK's attributes, the version matched by the prompt text at ingest wins", () => {
  // The run's time says v2 was live; its system text held v3.
  const active = activePromptOf(
    run({ matched: { name: "support-agent", version: 3, candidateId: null } }),
    catalog,
  );
  assert.equal(active?.kind === "catalog" && active.version, 3);
  assert.equal(active?.text, "v3");
  assert.equal(active?.source, "text_match");
});

test("the SDK's attributes win over a text match; a fallback read stays no active prompt", () => {
  const matched = { name: "support-agent", version: 3, candidateId: null };
  const sdk = activePromptOf(
    run({ prompt: { name: "support-agent", version: 2, source: "platform" }, matched }),
    catalog,
  );
  assert.equal(sdk?.kind === "catalog" && sdk.version, 2);
  assert.equal(sdk?.source, "sdk");
  assert.equal(
    activePromptOf(
      run({ prompt: { name: "support-agent", version: null, source: "fallback" }, matched }),
      catalog,
    ),
    null,
  );
});

test("a run whose text matched a candidate did not run a live version: no active prompt", () => {
  assert.equal(
    activePromptOf(
      run({ matched: { name: "support-agent", version: null, candidateId: "cand-1" } }),
      catalog,
    ),
    null,
  );
});

test("a text match on a version the timeline does not hold falls back to the live version", () => {
  const active = activePromptOf(
    run({ matched: { name: "support-agent", version: 9, candidateId: null } }),
    catalog,
  );
  assert.equal(active?.kind === "catalog" && active.version, 2);
  assert.equal(active?.source, "live_at_time");
});

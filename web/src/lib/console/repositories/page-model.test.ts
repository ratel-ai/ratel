import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentKeyLine,
  agentsFoundLine,
  detectionLine,
  mcpServerLinkLine,
  noMcpServersLine,
  offerFirstBuild,
  paneQuery,
  selectedPane,
  toolCountsLabel,
} from "./page-model";

test("the pane comes from the URL and survives a reload", () => {
  assert.deepEqual(selectedPane({ repo: "7" }, [5, 7]), { kind: "repository", repositoryId: 7 });
  assert.deepEqual(selectedPane({ view: "connection", repo: "7" }, [5, 7]), { kind: "connection" });
  assert.deepEqual(selectedPane({}, [5, 7]), { kind: "repository", repositoryId: 5 });
  assert.deepEqual(
    selectedPane({ repo: "9" }, [5]),
    { kind: "repository", repositoryId: 5 },
    "an unlinked id falls back",
  );
  assert.deepEqual(selectedPane({ repo: "x" }, []), { kind: "connection" });
  assert.equal(paneQuery({ kind: "repository", repositoryId: 7 }), "?repo=7");
  assert.equal(paneQuery({ kind: "connection" }), "?view=connection");
});

test("connected with nothing linked, the pane is the link step", () => {
  assert.deepEqual(selectedPane({}, [], [4242]), { kind: "link" });
  assert.deepEqual(selectedPane({ view: "link" }, [5], [4242]), { kind: "link" });
  assert.deepEqual(
    selectedPane({ view: "link" }, [5], []),
    { kind: "repository", repositoryId: 5 },
    "no repository left to link falls back",
  );
  assert.deepEqual(selectedPane({}, [5], [4242]), { kind: "repository", repositoryId: 5 });
  assert.deepEqual(selectedPane({ view: "connection" }, [], [4242]), { kind: "connection" });
  assert.deepEqual(selectedPane({}, [], []), { kind: "connection" });
  assert.equal(paneQuery({ kind: "link" }), "?view=link");
});

test("the scan status line counts the agents and names the newest commit", () => {
  assert.equal(
    agentsFoundLine([]),
    "No agents found yet. Ratel reads the code after a link: reload in a minute or two.",
  );
  assert.equal(
    agentsFoundLine([
      { detectedAtSha: "aaaaaaa111", detectedAt: "2026-11-01T00:00:00Z" },
      { detectedAtSha: "76e27c1999", detectedAt: "2026-11-02T00:00:00Z" },
    ]),
    "2 agents found at 76e27c1.",
  );
  assert.equal(
    agentsFoundLine([{ detectedAtSha: "76e27c1999", detectedAt: "2026-11-02T00:00:00Z" }]),
    "1 agent found at 76e27c1.",
  );
});

test("the detection line says what Ratel is doing", () => {
  const agent = { detectedAtSha: "76e27c1999", detectedAt: "2026-11-02T00:00:00Z" };
  const sha = "abcdef0123456789abcdef0123456789abcdef01";
  assert.deepEqual(detectionLine({ state: "queued" }, []), {
    text: "Finding agents: Ratel is reading the code. This page updates by itself.",
    busy: true,
  });
  assert.equal(detectionLine({ state: "running" }, [agent]).busy, true);
  assert.deepEqual(detectionLine({ state: "done", sha, found: 1, at: "x" }, [agent]), {
    text: "1 agent found at 76e27c1.",
    busy: false,
  });
  assert.deepEqual(
    detectionLine(
      { state: "done", sha, found: 1, at: "x", problem: "the model call failed: 529" },
      [agent],
    ),
    {
      text: "1 agent found at 76e27c1. Ratel could not read all of it: the model call failed: 529.",
      busy: false,
    },
  );
  assert.deepEqual(detectionLine({ state: "done", sha, found: 0, at: "x" }, []), {
    text: "Ratel read abcdef0 and found no agent. It looks for code that imports an agent framework, such as the Claude Agent SDK, Anthropic SDK, OpenAI Agents SDK, LangGraph, LangChain, Mastra, CrewAI, Pydantic AI or the Vercel AI SDK.",
    busy: false,
  });
  assert.deepEqual(detectionLine({ state: "failed", at: "x" }, []), {
    text: "Ratel couldn't read the code. Click Find agents to try again.",
    busy: false,
  });
  assert.deepEqual(
    detectionLine({ state: "skipped", reason: "repository not installed", at: "x" }, []),
    { text: "Ratel didn't read the code: repository not installed.", busy: false },
  );
  assert.deepEqual(detectionLine(null, []), {
    text: "No agents found yet. Ratel reads the code after a link: reload in a minute or two.",
    busy: false,
  });
});

test("tool counts are plural past one", () => {
  assert.equal(toolCountsLabel([]), null);
  assert.equal(toolCountsLabel([{ kind: "tool" }]), "1 tool");
  assert.equal(
    toolCountsLabel([{ kind: "tool" }, { kind: "tool" }, { kind: "mcp" }]),
    "2 tools · 1 MCP server",
  );
});

test("the first build is offered only with a linked repository and no build or sandbox", () => {
  const none = { latest: null, active: null };
  assert.equal(offerFirstBuild({ linkedRepositories: 0, simulatedAgents: [] }), false);
  assert.equal(offerFirstBuild({ linkedRepositories: 1, simulatedAgents: [] }), true);
  assert.equal(offerFirstBuild({ linkedRepositories: 1, simulatedAgents: [none] }), true);
  assert.equal(
    offerFirstBuild({
      linkedRepositories: 1,
      simulatedAgents: [none, { latest: {}, active: null }],
    }),
    false,
  );
  assert.equal(
    offerFirstBuild({ linkedRepositories: 1, simulatedAgents: [{ latest: null, active: {} }] }),
    false,
  );
});

test("the agent key line says why Ratel linked it, or what stops a link", () => {
  const scored = {
    agentKey: "claude",
    source: "framework" as const,
    confidence: 0.75,
    reasons: [
      { signal: "framework" as const, weight: 0.35, text: "same framework (claude-agent-sdk)" },
      { signal: "only-agent" as const, weight: 0.3, text: "only code agent in the repo" },
    ],
    subAgents: ["Explore", "Plan"],
  };
  assert.deepEqual(agentKeyLine({ link: scored, unlinked: null }), {
    value: "claude (75% sure)",
    why: "Linked to claude: same framework (claude-agent-sdk) and only code agent in the repo. Explore and Plan run under it and follow its link.",
  });
  const manual = { ...scored, source: "manual" as const, reasons: [], subAgents: [] };
  assert.deepEqual(agentKeyLine({ link: manual, unlinked: null }), {
    value: "claude (set by you)",
    why: null,
  });
  assert.deepEqual(
    agentKeyLine({
      link: null,
      unlinked: { kind: "tie", text: "k1 and k2 match it equally (90%)", candidates: [] },
    }),
    {
      value: "Not linked",
      why: "Not linked: k1 and k2 match it equally (90%). Choose its agent key below.",
    },
  );
  assert.deepEqual(agentKeyLine({ link: null, unlinked: null }), {
    value: "Not linked yet",
    why: null,
  });
});

test("the link of an MCP server says its key and why, a person's choice, or what stopped it", () => {
  const link = { serverKey: "acme-prod", source: "tools" as const, confidence: 0.874 };
  const reasons = [
    {
      signal: "tools" as const,
      weight: 0.874,
      text: "its code names 9 of the 10 tools in the traces",
    },
    { signal: "name" as const, weight: 0.4, text: "same name (acme)" },
  ];
  assert.deepEqual(mcpServerLinkLine({ link: { ...link, reasons }, unlinked: null }), {
    value: "acme-prod (87% sure)",
    why: "Linked to acme-prod: its code names 9 of the 10 tools in the traces and same name (acme).",
  });
  const manual = { source: "manual" as const, confidence: 1, reasons: [] };
  assert.deepEqual(
    [
      { ...manual, serverKey: "acme-prod" },
      { ...manual, serverKey: null },
    ].map((choice) => mcpServerLinkLine({ link: choice, unlinked: null }).value),
    ["acme-prod (set by you)", "No link (set by you)"],
  );
  const unlinked = { kind: "tie" as const, text: "one and two match prod equally", candidates: [] };
  assert.equal(
    mcpServerLinkLine({ link: null, unlinked }).why,
    "Not linked: one and two match prod equally. Choose its server below.",
  );
});

test("a repository with no MCP server says if Ratel looked, what it could not read, or that there is none", () => {
  const done = { state: "done" as const, sha: "abcdef1234", found: 1, at: "2026-11-30T09:00:00Z" };
  assert.match(noMcpServersLine(null), /Click Find agents/);
  assert.match(noMcpServersLine(done), /Click Find agents/, "read before the switch was on");
  assert.match(
    noMcpServersLine({ ...done, mcpServers: { found: 0 } }),
    /^No MCP server at abcdef1\./,
  );
  assert.match(
    noMcpServersLine({ ...done, mcpServers: { found: 0, problem: "the repository is too large" } }),
    /couldn't look.*too large/,
  );
});

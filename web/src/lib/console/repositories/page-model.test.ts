import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentsFoundLine,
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

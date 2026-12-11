import assert from "node:assert/strict";
import { test } from "node:test";
import { inferCommit } from "./infer-commit";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 10, minute));
const sha = (digit: string) => digit.repeat(40);
const trace = (minute: number, environment: string | null = null) => ({
  startedAt: at(minute),
  environment,
});

test("a deployment before the trace: its commit, confidence 0.7", () => {
  assert.deepEqual(
    inferCommit(
      trace(30),
      [
        { sha: sha("1"), environment: "production", occurredAt: at(5), onDefaultBranch: true },
        { sha: sha("2"), environment: "production", occurredAt: at(20), onDefaultBranch: true },
        // After the trace: not its commit.
        { sha: sha("3"), environment: "production", occurredAt: at(40), onDefaultBranch: true },
      ],
      [{ sha: sha("9"), occurredAt: at(25) }],
    ),
    { sha: sha("2"), confidence: 0.7, from: "deployment" },
  );
});

test("the environment matches: the deployment of that environment, confidence 0.8", () => {
  const deployments = [
    { sha: sha("1"), environment: "production", occurredAt: at(10), onDefaultBranch: true },
    { sha: sha("2"), environment: "staging", occurredAt: at(20), onDefaultBranch: true },
  ];
  assert.deepEqual(inferCommit(trace(30, "Production"), deployments, []), {
    sha: sha("1"),
    confidence: 0.8,
    from: "deployment",
  });
  assert.deepEqual(inferCommit(trace(30, "staging"), deployments, []), {
    sha: sha("2"),
    confidence: 0.8,
    from: "deployment",
  });
  // A deployment with no environment still counts, at 0.7.
  assert.deepEqual(
    inferCommit(
      trace(30, "preview"),
      [
        ...deployments,
        { sha: sha("4"), environment: null, occurredAt: at(15), onDefaultBranch: true },
      ],
      [],
    ),
    { sha: sha("4"), confidence: 0.7, from: "deployment" },
  );
});

test("only a push to the default branch: its commit, confidence 0.4", () => {
  assert.deepEqual(
    inferCommit(
      trace(30, "production"),
      // Another environment's deployment is passed over.
      [{ sha: sha("2"), environment: "staging", occurredAt: at(20), onDefaultBranch: true }],
      [
        { sha: sha("5"), occurredAt: at(10) },
        { sha: sha("6"), occurredAt: at(25) },
        { sha: sha("7"), occurredAt: at(35) },
      ],
    ),
    { sha: sha("6"), confidence: 0.4, from: "push" },
  );
});

test("nothing before the trace: no commit", () => {
  assert.equal(
    inferCommit(
      trace(30),
      [{ sha: sha("3"), environment: "production", occurredAt: at(31), onDefaultBranch: true }],
      [{ sha: sha("7"), occurredAt: at(45) }],
    ),
    null,
  );
  assert.equal(inferCommit(trace(30), [], []), null);
});

test("a deployment at the trace's start counts", () => {
  assert.deepEqual(
    inferCommit(
      trace(30),
      [{ sha: sha("1"), environment: null, occurredAt: at(30), onDefaultBranch: true }],
      [],
    ),
    { sha: sha("1"), confidence: 0.7, from: "deployment" },
  );
});

test("a trace with no environment takes only deployments of the default branch", () => {
  assert.deepEqual(
    inferCommit(
      trace(30),
      [
        { sha: sha("1"), environment: "production", occurredAt: at(10), onDefaultBranch: true },
        // A preview of a pull request's branch: not the commit of a trace with no environment.
        { sha: sha("2"), environment: "preview", occurredAt: at(20), onDefaultBranch: false },
      ],
      [],
    ),
    { sha: sha("1"), confidence: 0.7, from: "deployment" },
  );
  // With its environment, a trace takes that environment's deployment, of any branch.
  assert.deepEqual(
    inferCommit(
      trace(30, "preview"),
      [{ sha: sha("2"), environment: "preview", occurredAt: at(20), onDefaultBranch: false }],
      [],
    ),
    { sha: sha("2"), confidence: 0.8, from: "deployment" },
  );
});

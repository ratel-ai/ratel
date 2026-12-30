import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncidentInvestigation } from "@/lib/views/incidents/types";
import { investigationReply, MAX_SUMMARY_CHARS } from "./reply";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const INVESTIGATION: IncidentInvestigation = {
  incidentId: "incident-1",
  status: "done",
  skipReason: null,
  summary: "The **search** tool times out <!channel> & retries.",
  error: null,
  routineRunId: "run-1",
  threadId: "thread-1",
  cards: [
    { id: "card-1", kind: "proposal", title: "Raise the <timeout>" },
    { id: "card-2", kind: "notification", title: "Errors since 10:00" },
  ],
  createdAt: new Date("2026-12-21T10:00:00Z"),
  startedAt: new Date("2026-12-21T10:00:00Z"),
  finishedAt: new Date("2026-12-21T10:01:00Z"),
};

test("a finding is the agent's words, escaped, with its cards and the incident", () => {
  const { text } = investigationReply(
    { projectId: PROJECT, incidentId: "incident-1", investigation: INVESTIGATION },
    "https://ratel.test",
  );
  assert.equal(
    text,
    [
      ":mag: *Ratel's agent looked into this alert*",
      "The *search* tool times out &lt;!channel&gt; &amp; retries.",
      `Proposal: <https://ratel.test/project/${PROJECT}/agent?thread=thread-1|Raise the &lt;timeout&gt;>`,
      `Notification: <https://ratel.test/project/${PROJECT}/agent?thread=thread-1|Errors since 10:00>`,
      `<https://ratel.test/project/${PROJECT}/alerts/incidents/incident-1|Open the incident>`,
    ].join("\n"),
  );
});

test("the triage's no-action says why; a long finding is cut", () => {
  const skipped = investigationReply(
    {
      projectId: PROJECT,
      incidentId: "incident-1",
      investigation: {
        ...INVESTIGATION,
        status: "skipped",
        skipReason: "triage_no_action",
        summary: "It recovered in the same window.",
        cards: [],
      },
    },
    "https://ratel.test",
  ).text;
  assert.equal(
    skipped.split("\n").slice(0, 2).join("\n"),
    ":information_source: *Ratel's agent saw no need to investigate*\nIt recovered in the same window.",
  );
  const long = investigationReply(
    {
      projectId: PROJECT,
      incidentId: "incident-1",
      investigation: { ...INVESTIGATION, summary: "x".repeat(MAX_SUMMARY_CHARS * 2), cards: [] },
    },
    "https://ratel.test",
  ).text;
  assert.ok(long.length < MAX_SUMMARY_CHARS + 300);
  assert.match(long, /x…\n<https:/);
});

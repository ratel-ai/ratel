import assert from "node:assert/strict";
import { test } from "node:test";
import { type CardTopicInput, cardTopic, topicWords } from "./card-topic";

const card = (shape: Partial<CardTopicInput>): CardTopicInput => ({
  kind: "notification",
  action: null,
  origin: null,
  ...shape,
});
const proposal = (operationId: string) =>
  card({ kind: "proposal", action: { operationId, params: {} } });
const routine = (name: string, event: string | null): CardTopicInput["origin"] => ({
  kind: "routine",
  name,
  trigger: event ? "event" : "schedule",
  event,
  at: "2026-12-08T10:00:00.000Z",
});
const ids = (operations: string[]) => operations.map((id) => cardTopic(proposal(id)).id);
const all = (operations: string[], topic: string) =>
  assert.deepEqual(
    ids(operations),
    operations.map(() => topic),
    operations.join(", "),
  );

test("a notification is an update: information only", () => {
  assert.deepEqual(cardTopic(card({})), {
    id: "notification",
    label: "Update",
    icon: "bell",
    tone: "neutral",
  });
  assert.equal(cardTopic(card({ origin: routine("Trace sweep", null) })).id, "notification");
});

test("a change of how the agent is set up: prompt, model, skill, memory, routine, catalog", () => {
  all(
    [
      "create_prompt",
      "edit_prompt",
      "create_model",
      "edit_model",
      "create_skill",
      "update_skill",
      "publish_skill",
      "archive_skill",
      "import_skills",
      "save_agent_memory",
      "change_agent_memory",
      "delete_agent_memory",
      "create_agent_routine",
      "change_agent_routine",
      "enable_agent_routine",
      "disable_agent_routine",
      "run_agent_routine",
      "set_catalog_override",
      "review_description_rewrite",
      "generate_tool_crafts",
    ],
    "agent",
  );
  assert.deepEqual(cardTopic(proposal("edit_prompt")), {
    id: "agent",
    label: "Agent setup",
    icon: "sliders",
    tone: "violet",
  });
});

test("a change of what watches the agent: alert, dashboard, scorer, trace property, eval", () => {
  all(
    [
      "change_alert",
      "change_alert_destination",
      "change_dashboard",
      "import_dashboard",
      "change_overview_layout",
      "change_scorer",
      "change_task_scorer",
      "change_trace_property",
      "set_health_signal_hidden",
      "evals_create",
      "evals_start_run",
      "change_task_eval_set",
      "change_fix_eval_set",
    ],
    "monitoring",
  );
  assert.deepEqual(cardTopic(proposal("change_alert")), {
    id: "monitoring",
    label: "Monitoring",
    icon: "activity",
    tone: "info",
  });
});

test("a change of the code: a repository operation, or a card that a GitHub event made", () => {
  all(
    [
      "repository_link",
      "repository_open_setup_pr",
      "code_agent_update",
      "sandbox_build_start",
      "sandbox_run",
    ],
    "code",
  );
  const watch = card({ origin: routine("Code change watch", "github.push") });
  assert.deepEqual(cardTopic(watch), {
    id: "code",
    label: "Code change",
    icon: "git",
    tone: "success",
  });
  assert.equal(
    cardTopic(card({ origin: routine("Deploy watch", "github.deployment_status") })).id,
    "code",
  );
});

test("the operation of a proposal says more than the event that made it", () => {
  const made = { ...proposal("change_alert"), origin: routine("Code change watch", "github.push") };
  assert.equal(cardTopic(made).id, "monitoring");
});

test("the answer to a question the member asked in the background", () => {
  const origin = {
    kind: "request" as const,
    text: "Which tools fail?",
    by: "Ada",
    at: "2026-12-08T10:00:00.000Z",
  };
  assert.deepEqual(cardTopic(card({ origin })), {
    id: "answer",
    label: "Answer",
    icon: "message",
    tone: "accent",
  });
  // A proposal the question led to is named by what it changes.
  assert.equal(cardTopic({ ...proposal("edit_prompt"), origin }).id, "agent");
});

test("any other proposal needs a decision", () => {
  for (const shape of [
    proposal("set_agent_slack_channel"),
    proposal("something_new"),
    card({ kind: "proposal" }),
  ]) {
    assert.deepEqual(cardTopic(shape), {
      id: "decision",
      label: "Decision",
      icon: "scale",
      tone: "warning",
    });
  }
});

test("a word inside another word does not name a topic", () => {
  // "remodel" is not a model, "alerting_off" is not the alert operation family's word.
  assert.equal(cardTopic(proposal("remodel_layout")).id, "decision");
});

test("a notification is named by where it comes from, also when it carries an operation", () => {
  // Only a proposal runs its operation: a notification's is no change to name.
  const noted = card({ action: { operationId: "change_alert", params: {} } });
  assert.equal(cardTopic(noted).id, "notification");
  assert.equal(
    cardTopic({ ...noted, origin: routine("Code change watch", "github.push") }).id,
    "code",
  );
});

test("the words over a title: the topic, then the thing the call changes", () => {
  assert.deepEqual(topicWords(proposal("change_alert"), "plain"), ["Monitoring", "Alert"]);
  assert.deepEqual(topicWords(proposal("change_alert"), "deck"), ["Alert"]);
  const named = (operationId: string, params: Record<string, unknown>) =>
    topicWords({ ...proposal(operationId), action: { operationId, params } }, "deck");
  assert.deepEqual(named("change_alert", { action: "create", alert: { name: "Slow answers" } }), [
    "Alert",
    "Slow answers",
  ]);
  assert.deepEqual(named("change_dashboard", { action: "create", name: "Refunds" }), [
    "Dashboard",
    "Refunds",
  ]);
  assert.deepEqual(topicWords(proposal("change_task_scorer"), "plain"), ["Monitoring", "Scorer"]);
  assert.deepEqual(topicWords(proposal("import_skills"), "plain"), ["Agent setup", "Skill"]);
  assert.deepEqual(topicWords(proposal("repository_link"), "plain"), ["Code change", "Repository"]);
  assert.deepEqual(topicWords(proposal("something_new"), "plain"), ["Decision"]);
});

test("the words over a title never say the topic twice", () => {
  assert.deepEqual(topicWords(proposal("code_agent_update"), "plain"), ["Code change"]);
});

test("the words over a title name the routine that made a card, and a fix by its kind and task", () => {
  assert.deepEqual(topicWords(card({ origin: routine("Trace sweep", null) }), "plain"), [
    "Update",
    "Trace sweep",
  ]);
  assert.deepEqual(topicWords(card({}), "plain"), ["Update"]);
  const fix = { kindLabel: "Edit a prompt", task: "Refunds" } as NonNullable<
    Parameters<typeof topicWords>[0]["fix"]
  >;
  assert.deepEqual(topicWords({ ...proposal("edit_prompt"), fix }, "plain"), [
    "Edit a prompt",
    "Refunds",
  ]);
  assert.deepEqual(
    topicWords({ ...proposal("edit_prompt"), fix: { ...fix, task: null } }, "plain"),
    ["Edit a prompt"],
  );
});

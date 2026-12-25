import assert from "node:assert/strict";
import { test } from "node:test";
import {
  abilityDraftPrompt,
  existingToolOf,
  parseAbilityDraft,
  standInAbilityModel,
} from "./ability-draft";

const TAKEN = new Set(["get_project_schedule"]);

test("a drafted tool becomes a definition the replay adds beside the agent's tools", () => {
  const tool = parseAbilityDraft(
    JSON.stringify({
      name: "schedule_inspection",
      description: " Book an inspection for a project. ",
      parameters: [
        { name: "project_id", type: "string", description: "The project.", required: true },
        { name: "date", type: "date", description: "When.", required: false },
        { name: "project_id", type: "string", description: "Twice.", required: true },
        { name: "Bad Name", type: "string", description: "", required: true },
      ],
    }),
    TAKEN,
  );
  assert.deepEqual(tool, {
    name: "schedule_inspection",
    description: "Book an inspection for a project.",
    parameters: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "The project." },
        date: { type: "string", description: "When." },
      },
      required: ["project_id"],
    },
    replaces: [],
    added: true,
  });
});

test("an answer with a taken name, an odd name, no description or no JSON is no draft", () => {
  const draft = (value: unknown) => parseAbilityDraft(JSON.stringify(value), TAKEN);
  assert.equal(draft({ name: "get_project_schedule", description: "x", parameters: [] }), null);
  assert.equal(draft({ name: "Schedule It", description: "x", parameters: [] }), null);
  assert.equal(draft({ name: "schedule_inspection", description: " ", parameters: [] }), null);
  assert.equal(parseAbilityDraft("not json", TAKEN), null);
  assert.equal(
    draft({ name: "schedule_inspection", description: "x" })?.name,
    "schedule_inspection",
  );
});

test("the prompt names the ability and the agent's own tools, and nothing else", () => {
  const prompt = abilityDraftPrompt("schedule inspections", [
    { name: "get_project_schedule", description: "Read a project's schedule." },
  ]);
  assert.match(prompt.user, /What people ask for: schedule inspections/);
  assert.match(prompt.user, /- get_project_schedule: Read a project's schedule\./);
  assert.match(abilityDraftPrompt("book rentals", []).user, /\(none known\)/);
});

test("the local stand-in drafts a usable tool with no model", async () => {
  const reply = await standInAbilityModel("book equipment rentals", "stand-in").complete({
    system: "",
    user: "",
    maxTokens: 1,
  });
  assert.deepEqual(reply.usage, { inputTokens: 0, outputTokens: 0 });
  assert.equal(parseAbilityDraft(reply.text, TAKEN)?.name, "book_equipment_rentals");
});

test("a listed tool that already does the request is read from the answer; a made-up name is not", () => {
  const answer = (existing: unknown) => JSON.stringify({ existing, name: "", parameters: [] });
  assert.equal(existingToolOf(answer("get_project_schedule"), TAKEN), "get_project_schedule");
  assert.equal(existingToolOf(answer(""), TAKEN), null);
  assert.equal(existingToolOf(answer("no_such_tool"), TAKEN), null);
  assert.equal(existingToolOf(answer(4), TAKEN), null);
  assert.equal(existingToolOf("not json", TAKEN), null);
});

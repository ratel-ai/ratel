import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ErrorHint,
  errorHint,
  hintedAccount,
  hintedArgument,
  hintedLimit,
  parseErrorHint,
} from "./hints";

/**
 * The hint rules against a labelled set of error messages. The messages are
 * written for the test, in the shapes tools send (a named argument, a limit, a
 * tool to use instead, an account to connect, a state of the world, a bare
 * code); none is a customer's.
 *
 * The set is in two halves. The rules were written against DEV. HELD_OUT was
 * labelled before the rules ran on it and is not used to write them: it says
 * how the rules do on messages they have not seen. On both halves a rule may
 * miss (it then says nothing, and the fix says the general change) but may
 * never state a specific the label does not have.
 */

interface Labelled {
  message: string;
  /** What a person reads in it; null when it names nothing to change. */
  hint: ErrorHint | null;
}

const DEV: readonly Labelled[] = [
  {
    message: "Description must be 10000 characters or less",
    hint: { argument: "Description", limit: { value: 10000, unit: "characters" } },
  },
  {
    message:
      "Invalid statusKey or statusId — status not available in the destination project. Available: To Do (aaa111; workspace:bbb222), Done (ccc333; workspace:bbb222).",
    hint: { argument: "statusKey" },
  },
  {
    message: "No valid GitHub token available. Please connect your GitHub account.",
    hint: { account: "GitHub" },
  },
  {
    message:
      "This document has no downloadable file. It may be a text-only document — use get_document_content to read its text instead.",
    hint: { tool: "get_document_content" },
  },
  { message: "Requested item was not found or is not accessible.", hint: null },
  { message: "validation_failed", hint: null },
  { message: "Only Acme-authored documents can be updated via MCP", hint: null },
  { message: "missing required field assignee", hint: { argument: "assignee" } },
  { message: "title is required", hint: { argument: "title" } },
  { message: "The value is required", hint: null },
  { message: "Task not found", hint: null },
  { message: "Order is not shipped yet", hint: null },
  { message: "`due_date` must be an ISO 8601 date", hint: { argument: "due_date" } },
  {
    message: "Parameter 'limit' must be at most 100 items",
    hint: { argument: "limit", limit: { value: 100, unit: "items" } },
  },
  { message: "Please reconnect your Slack workspace", hint: { account: "Slack" } },
  { message: "Not authenticated", hint: null },
  { message: "Rate limit exceeded, retry in 30 seconds", hint: null },
  { message: "Request timed out after 30000 ms", hint: null },
  { message: "Instead, call filter_tasks with a project id", hint: { tool: "filter_tasks" } },
  {
    message: "Comment body exceeds the maximum of 4,000 characters",
    hint: { limit: { value: 4000, unit: "characters" } },
  },
  { message: "Internal server error", hint: null },
  { message: "Forbidden: you do not have permission to edit this page", hint: null },
  { message: "Use a shorter title instead", hint: null },
  { message: "Your session has expired, sign in again", hint: null },
  { message: "projectId is invalid", hint: { argument: "projectId" } },
  {
    message: "Query too long: at most 256 characters",
    hint: { argument: "Query", limit: { value: 256, unit: "characters" } },
  },
  { message: "Linear API key is missing", hint: { account: "Linear" } },
  { message: "Tool search_documents is not available for this workspace", hint: null },
];

const HELD_OUT: readonly Labelled[] = [
  { message: "Field 'priority' must be one of the allowed values", hint: { argument: "priority" } },
  { message: "Name cannot be empty", hint: { argument: "Name" } },
  // "fewer than N" allows N - 1: the limit kept is the largest value that works.
  {
    message: "Title must be less than 80 characters",
    hint: { argument: "Title", limit: { value: 79, unit: "characters" } },
  },
  {
    message: "tags must have fewer than 10 items",
    hint: { argument: "tags", limit: { value: 9, unit: "items" } },
  },
  {
    message: "Title must be no more than 80 characters",
    hint: { argument: "Title", limit: { value: 80, unit: "characters" } },
  },
  {
    message: "Summary must be 500 characters or fewer",
    hint: { argument: "Summary", limit: { value: 500, unit: "characters" } },
  },
  {
    message: "Too many recipients: no more than 20 items per request",
    hint: { limit: { value: 20, unit: "items" } },
  },
  {
    message: "Your Notion integration is not connected. Connect your Notion workspace in settings.",
    hint: { account: "Notion" },
  },
  {
    message: "For archived pages, use restore_page instead of update_page",
    hint: { tool: "restore_page" },
  },
  { message: "Customer is not eligible for a refund", hint: null },
  { message: "Unexpected error while saving", hint: null },
  { message: "unknown field colour", hint: { argument: "colour" } },
  { message: "Payload too large", hint: null },
  { message: "Jira access token has expired", hint: { account: "Jira" } },
  { message: "end_date must be after start_date", hint: { argument: "end_date" } },
  { message: "Invalid cursor", hint: { argument: "cursor" } },
  { message: "The request body is not valid JSON", hint: null },
  { message: "Board 4f2a91c3 does not exist", hint: null },
  {
    message: "Message exceeds limit of 40000 characters",
    hint: { argument: "Message", limit: { value: 40000, unit: "characters" } },
  },
  { message: "You have exceeded your monthly quota", hint: null },
  { message: "Not signed in to Figma. Sign in to Figma to continue.", hint: { account: "Figma" } },
  { message: "assigneeId: expected a UUID", hint: { argument: "assigneeId" } },
  { message: "Could not reach upstream service (502)", hint: null },
  { message: "Attachment must be smaller than 5 MB", hint: { argument: "Attachment" } },
  {
    message: "labels must contain at most 10 items",
    hint: { argument: "labels", limit: { value: 10, unit: "items" } },
  },
  { message: "No active Salesforce credentials for this user", hint: { account: "Salesforce" } },
  { message: "Email address is invalid", hint: null },
  { message: "Use the search endpoint instead", hint: null },
  { message: "Workspace connection has been revoked", hint: null },
];

const FIELDS = ["argument", "limit", "tool", "account"] as const;

/** Each field the label or the rules state: read right, missed, or stated wrongly. */
function score(set: readonly Labelled[]) {
  let right = 0;
  let missed = 0;
  const wrong: string[] = [];
  for (const { message, hint } of set) {
    const read = errorHint(message);
    for (const field of FIELDS) {
      const want = hint?.[field];
      const got = read?.[field];
      if (got === undefined && want === undefined) continue;
      if (got === undefined) missed += 1;
      else if (JSON.stringify(got) === JSON.stringify(want)) right += 1;
      else
        wrong.push(
          `${field} of "${message}": read ${JSON.stringify(got)}, labelled ${JSON.stringify(want ?? null)}`,
        );
    }
  }
  return { right, missed, wrong, recall: right + missed === 0 ? 1 : right / (right + missed) };
}

test("on the messages the rules were written against, every labelled specific is read and none is made up", () => {
  const { missed, wrong } = score(DEV);
  assert.deepEqual(wrong, []);
  assert.equal(missed, 0);
});

test("on messages the rules were not written against, no specific is made up, and most are read", () => {
  const { right, missed, wrong, recall } = score(HELD_OUT);
  // A wrong specific would put a wrong argument or limit in a customer's fix: none is allowed.
  assert.deepEqual(wrong, []);
  // What it reads on unseen shapes; a miss only costs the specific, the general change is still said.
  assert.ok(recall >= 0.6, `read ${right} of ${right + missed} labelled specifics`);
});

test("an argument is a word the message treats as one, never a joining word or the subject of a sentence", () => {
  assert.equal(hintedArgument("Requested item was not found or is not accessible."), null);
  assert.equal(hintedArgument("Order is not shipped yet"), null);
  assert.equal(hintedArgument("status_key is not one of the allowed values"), "status_key");
  assert.equal(hintedArgument("'title' is not a string"), "title");
  assert.equal(hintedArgument("argument query cannot be blank"), "query");
});

test("a limit needs a number and a unit said as an upper bound", () => {
  assert.deepEqual(hintedLimit("at most 1,500 tokens"), { value: 1500, unit: "tokens" });
  assert.deepEqual(hintedLimit("200-item limit"), { value: 200, unit: "items" });
  assert.equal(hintedLimit("retry in 30 seconds"), null);
  assert.equal(hintedLimit("found 12 items"), null);
  assert.equal(hintedLimit("limit exceeded"), null);
});

test("an account is the service's name, without the words around it", () => {
  assert.equal(hintedAccount("No valid GitHub token available"), "GitHub");
  assert.equal(
    hintedAccount("Connect your Google Calendar account to continue"),
    "Google Calendar",
  );
  assert.equal(hintedAccount("Your access token has expired"), null);
  assert.equal(hintedAccount("No API key provided"), null);
});

test("a stored hint is read back field by field; anything else in it is dropped", () => {
  assert.deepEqual(
    parseErrorHint({
      argument: "title",
      limit: { value: 80, unit: "characters" },
      sample: "the raw message",
    }),
    { argument: "title", limit: { value: 80, unit: "characters" } },
  );
  assert.deepEqual(parseErrorHint({ tool: "get_page", limit: { value: 5, unit: "megabytes" } }), {
    tool: "get_page",
  });
  assert.equal(parseErrorHint({ limit: { value: -1, unit: "items" } }), null);
  assert.equal(parseErrorHint(null), null);
  assert.equal(parseErrorHint("title"), null);
});

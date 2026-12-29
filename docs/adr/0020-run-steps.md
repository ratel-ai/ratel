# 20. Run steps: every project read by the steps its traces show

## Status

Accepted. On for every project: it first shipped behind one switch, `runSteps` (Ratel Cloud's
`cloud-run-steps`), and the switch is removed. Supersedes the project kind of
[ADR 0017](0017-project-profiles.md): its detection, its picker and its MCP tools are removed.

## Context

Ratel was built for one kind of agent: a person asks, a model answers, tools run in between. Many
projects are not that. An agent host (Beluga MCP) sees the calls someone else's agent makes to its
tools and never the person's message; a tool server sees one tool call per trace; a pipeline runs
model calls nobody typed. They were asked to "turn on message content", got word-based readings at
0%, and were shown chats that are not there.

ADR 0017 answered with a project kind: detect a category (chat, agent host, tool server, search
gateway, pipeline), read every page through it, and let an admin correct it. Users do not think in
those categories, a project is often more than one, and each new category needed its own copy and
views. It also shipped on for everyone without a flag.

The better answer is that the traces already say what a project does. A step is any span: a model
call, a tool call, a search, an agent step, a pipeline stage. Expect only the step types that are
there, and read every project the same way.

## Decision

**One change, on for every project** (first behind the switch `runSteps`):

1. **Content is asked for per step type seen** (`readings/trace-signals/run-steps/content.ts`, from
   the setup facts every signal run stores). Model calls with empty text: capture is off, and the
   console says so. No model call at all: there is no message to capture, so nothing is asked for
   and the pages say "No message in these traces".
2. **Readings that need words say "Not measured"** for traces without words, never 0%.
3. **A trace without a model call opens as a run timeline**, not as a chat.
4. **The run-level issues** (failures by release, one caller misusing a tool, a tool failing on many
   calls, people giving up after a failed run, stalled calls, telemetry gaps) are raised, with the
   root-span reads they need.
5. **Tasks › By steps.** Tasks today group runs by the tools they call. By steps groups every turn
   (one trace) by all the steps its trace shows, with each step's fail rate, retries, time and own
   time, how turns move between steps, and the common sequences. Its conversation links a turn to
   the others; it is not the unit, as an hours-long conversation would never repeat.

No project kind is read, stored or shown anywhere.

**It lives in Tasks, not on a page of its own.** Tasks are already "what the agent does, step by
step"; By steps widens that from tool calls to every step. Intents › Flows stays what it is: what
people want next, ask after ask. The word "flow" is left to it.

**Read beside the ledger.** The steps are read from `otel_spans` in each signal run
(`readings/trace-signals/run-steps/`, the newest 50,000 spans of the window) and stored as
`summary.runSteps`, best-effort. The turn ledger is unchanged: widening its step kinds would change
turn segmentation and every detector even with the switch off.

## Consequences

- Off, every page, MCP answer and signal run reads as before #571. On, a tool server or an agent
  host is never told content is missing, and a chat with capture off still is.
- Tasks has two views behind the switch: By tools, the tasks as before, and By steps. Moving the
  tasks themselves onto every step type (mining, scores, fixes) is a later step, and needs model
  calls and other spans as ledger steps behind this switch.
- Configuration comes from what users choose to show and how they define tasks, intents and fixes,
  not from a category.
- The `project_profile_overrides` table stays until a migration drops it, so no data is deleted.
- A busy window reads its newest spans and says so. The read goes back from the window's end in
  slices of 1, 2, 4... days until it has them, each with its own ClickHouse memory limit: one query
  over the whole window reads every span of it first. Medians keep at most 400 timings per step.

import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import { codeAgents } from "../code-agents/schema";

/**
 * One simulated tool of a code agent (behind `githubRepositories`). The drain step
 * `tool_recordings` writes a row for each tool the code agent declares or its linked agent key
 * calls. `source` says what answers it in a sandbox: `recorded` (it has recorded calls),
 * `generated` (only the model) or `code` (the builder wrote a simulator in code; the drain step
 * never changes that source). `example_count` is the number of its recordings.
 */
export const toolSimulators = pgTable(
  "tool_simulators",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    codeAgentId: uuid("code_agent_id")
      .notNull()
      .references(() => codeAgents.id, { onDelete: "cascade" }),
    toolName: text("tool_name").notNull(),
    /** The JSON schema of the tool's input, when the code or the call declares one. */
    schema: jsonb("schema").$type<unknown>(),
    description: text("description"),
    /** What the builder learned about the tool, for the model. */
    notes: text("notes"),
    /** `recorded` | `code` | `generated`. */
    source: text("source").notNull().default("generated"),
    exampleCount: integer("example_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tool_simulators_agent_tool_idx").on(t.codeAgentId, t.toolName),
    index("tool_simulators_project_tool_idx").on(t.projectId, t.toolName),
  ],
);

/**
 * One recorded call of a simulated tool, from a tool span of the code agent's linked agent key.
 * Args and result are redacted (`domain/redact.ts`) before they are written. At most 200 per tool,
 * the newest by `seen_at`. `args_hash` is the SHA-256 of the canonical JSON of the redacted args.
 */
export const toolRecordings = pgTable(
  "tool_recordings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    toolSimulatorId: uuid("tool_simulator_id")
      .notNull()
      .references(() => toolSimulators.id, { onDelete: "cascade" }),
    argsHash: text("args_hash").notNull(),
    args: jsonb("args").$type<unknown>().notNull(),
    result: jsonb("result").$type<unknown>().notNull(),
    traceId: text("trace_id").notNull(),
    /** The span the call came from: a span is recorded once. */
    spanId: text("span_id").notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("tool_recordings_span_idx").on(t.toolSimulatorId, t.spanId),
    index("tool_recordings_hash_idx").on(t.toolSimulatorId, t.argsHash, t.seenAt),
    index("tool_recordings_seen_idx").on(t.toolSimulatorId, t.seenAt),
  ],
);

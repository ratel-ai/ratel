import { bigint, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";
import type { ImageSource } from "../source-build/image-source";
import type { CodeAgentPrompt, CodeAgentTool, ModelFacts } from "./domain/facts";
import type { ManualFields } from "./domain/merge";

/**
 * The agents a linked repository's code holds, one row per folder, language and agent key. An
 * agent found by its folder has the key `""`; an agent found where the code sets an agent key of
 * the project's traces has that key, and one app folder can hold many. The detection
 * (`detect.ts`) writes them at a commit, `detected_at_sha`.
 * `manual` holds the fields the customer fixed, with their values: a detection never overwrites
 * them. An agent the last detection did not find stays, `missing`. Unlinking keeps the rows.
 */
export const codeAgents = pgTable(
  "code_agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: bigint("repository_id", { mode: "number" }).notNull(),
    /** The project folder that holds the agent; `""` is the repository's root. */
    folder: text("folder").notNull(),
    /** `python` or `typescript` (JavaScript counts as TypeScript). */
    language: text("language").notNull(),
    /**
     * The agent key of the traces that its code sets as a string (`entry_point` is the file that
     * sets it), or `""` for an agent found by its folder.
     */
    agentKey: text("agent_key").notNull().default(""),
    name: text("name").notNull(),
    entryPoint: text("entry_point").notNull(),
    framework: text("framework").notNull(),
    model: text("model"),
    prompts: jsonb("prompts").$type<CodeAgentPrompt[]>().notNull().default([]),
    /** Its tools, the MCP servers it connects to (`kind` `mcp`) and the provider's tools (`client`). */
    tools: jsonb("tools").$type<CodeAgentTool[]>().notNull().default([]),
    dockerfilePath: text("dockerfile_path"),
    configPath: text("config_path"),
    detectedAtSha: text("detected_at_sha").notNull(),
    /** How its sandbox runs: `image` (its Dockerfile), `simulated`, or not decided (null). */
    sandboxPath: text("sandbox_path"),
    /**
     * Where the image of an `image` agent comes from: `ratel_build` (`Build on Ratel`, a source
     * build of each commit) or `ci` (`ratel push --ci` in the customer's CI). Null: `ci`, as before.
     */
    imageSource: text("image_source").$type<ImageSource>(),
    /** `detected`, `static` (no model facts) or `missing`. */
    status: text("status").notNull(),
    manual: jsonb("manual").$type<ManualFields>().notNull().default({}),
    /**
     * The model's own facts and the fingerprint of the input they answer, without the fixes and the
     * static facts of the columns above. A detection with an equal input reuses them and makes no
     * model call. Null: the last call failed, or none was made.
     */
    modelFacts: jsonb("model_facts").$type<ModelFacts>(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("code_agents_folder_key_idx").on(
      t.projectId,
      t.repositoryId,
      t.language,
      t.folder,
      t.agentKey,
    ),
  ],
);

export type CodeAgentRow = typeof codeAgents.$inferSelect;

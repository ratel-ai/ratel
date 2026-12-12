import { pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The onboarding steps a project skipped. The only state the flow stores: every other state is
 * read from the project's data (`steps.ts`). A row is a skip; un-skipping deletes it.
 */
export const onboardingSkippedSteps = pgTable(
  "onboarding_skipped_steps",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // An `OnboardingStepId`. Text, not an enum: a step added later needs no migration.
    step: text("step").notNull(),
    skippedAt: timestamp("skipped_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.step] })],
);

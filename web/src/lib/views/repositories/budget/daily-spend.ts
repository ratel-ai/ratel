import { and, eq, sql } from "drizzle-orm";
import type { DailyBudgetName } from "@/lib/contracts/usage-limits";
import type { getDb } from "@/lib/platform/db/client";
import { repositoryDailySpend } from "./schema";

/** The spend of one daily budget that Ratel pays, for each organization and UTC day. */
export type DailySpend = {
  /** Holds `usd` when the day's spend with it stays within `maxUsd`. */
  hold(organizationId: string, day: string, usd: number, maxUsd: number): Promise<boolean>;
  /** Replaces what was held with what was spent. */
  settle(organizationId: string, day: string, heldUsd: number, spentUsd: number): Promise<void>;
};

type Db = Pick<ReturnType<typeof getDb>, "insert" | "update">;

/** {@link DailySpend} of one budget on Postgres (`repository_daily_spend`). */
export function createDrizzleDailySpend(db: Db, budget: DailyBudgetName): DailySpend {
  const t = repositoryDailySpend;
  return {
    async hold(organizationId, day, usd, maxUsd) {
      if (usd > maxUsd) return false;
      // One statement: two holds at the same time cannot both take the last of the budget.
      const held = await db
        .insert(t)
        .values({ organizationId, day, budget, usd })
        .onConflictDoUpdate({
          target: [t.organizationId, t.day, t.budget],
          set: { usd: sql`${t.usd} + excluded.usd` },
          setWhere: sql`${t.usd} + excluded.usd <= ${maxUsd}`,
        })
        .returning({ usd: t.usd });
      return held.length > 0;
    },

    async settle(organizationId, day, heldUsd, spentUsd) {
      await db
        .update(t)
        .set({
          usd: sql`greatest(0, ${t.usd} - ${heldUsd}::double precision + ${spentUsd}::double precision)`,
        })
        .where(and(eq(t.organizationId, organizationId), eq(t.day, day), eq(t.budget, budget)));
    },
  };
}

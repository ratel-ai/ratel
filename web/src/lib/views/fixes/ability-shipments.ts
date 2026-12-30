import { and, desc, eq, gte, like } from "drizzle-orm";
import type { PageDb } from "@/lib/views/traces/sentiment/page-queries";
import { ABILITY_FIX_PREFIX } from "./ability-fixes";
import { fixShipments } from "./schema";

/** When each ability's tool last shipped, by fix id, since `from`. */
export async function abilityShipments(
  projectId: string,
  from: Date,
  db: PageDb,
): Promise<Map<string, Date>> {
  const rows = await db
    .select({ fixId: fixShipments.fixId, shippedAt: fixShipments.shippedAt })
    .from(fixShipments)
    .where(
      and(
        eq(fixShipments.projectId, projectId),
        like(fixShipments.fixId, `${ABILITY_FIX_PREFIX}%`),
        gte(fixShipments.shippedAt, from),
      ),
    )
    .orderBy(desc(fixShipments.shippedAt));
  const out = new Map<string, Date>();
  for (const { fixId, shippedAt } of rows) if (!out.has(fixId)) out.set(fixId, shippedAt);
  return out;
}

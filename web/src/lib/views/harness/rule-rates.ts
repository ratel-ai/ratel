import type { ClickHouseClient } from "@clickhouse/client";
import { getLogger } from "@/lib/platform/logger";
import { readsOf } from "@/lib/views/scorers/config";
import { scorerHref } from "@/lib/views/scorers/paths";
import { lastLiveChange } from "./live-texts";
import type { HarnessDb } from "./queries";
import type { ApprovedRule } from "./rules";
import { FLOOR, MIN_SCORED, NORMAL_DAYS, RECENT_DAYS } from "./thresholds";
import { ruleLevels } from "./watch-facts";

/**
 * How often each approved rule passes on live tasks now, for the page, the dialog that turns a part on and
 * the MCP server. Ratel starts a round for a rule under the floor, also on a healthy agent when the rule
 * is too strict (ADR-0039, decision 22).
 */

const DAY_MS = 86_400_000;
const FLOOR_TEXT = `${Math.round(FLOOR * 100)}%`;

export type RuleRate = {
  id: string;
  name: string;
  /** Where a person changes the rule. */
  href: string;
  /** The scored live tasks that count: of the live texts and of the rule as they are now. */
  scored: number;
  /** Null: too few tasks, or scores that will not count when a part is on. */
  passRate: number | null;
  isLow: boolean;
};

export type RuleRates = {
  rates: RuleRate[];
  /** The last change of the live prompt or playbook, when it is why older scores do not count. */
  since: Date | null;
};

export async function ruleRates(
  projectId: string,
  rules: readonly ApprovedRule[],
  now: Date,
  { db, client }: { db: HarnessDb; client: () => Promise<ClickHouseClient> },
): Promise<RuleRates> {
  const oldest = new Date(now.getTime() - (RECENT_DAYS + NORMAL_DAYS) * DAY_MS);
  const changed = await lastLiveChange(projectId, db);
  // The scores of the text before say nothing about the agent of now.
  const since = changed && changed > oldest ? changed : null;
  const from = since ?? oldest;
  // The switch changes what an old judge reads, so its rate from now on is not known.
  const same = rules.flatMap(({ scorer }) => (readsOf(scorer) === "reply" ? [] : [scorer]));
  const all = { recent: { from, to: now }, normal: { from, to: from } };
  const topicNames = async () => new Map<string, string>();
  const levels = await ruleLevels(projectId, same, all, { db, client, topicNames }).catch((err) => {
    // A person can still change the switch without the rates.
    getLogger("harness").error({ err, project_id: projectId }, "harness_rule_rates_not_read");
    return [];
  });
  const rates = rules.map(({ scorer: { id, name } }) => {
    const { runs = 0, passed = 0 } = levels.find((level) => level.id === id)?.recent ?? {};
    const passRate = runs >= MIN_SCORED ? passed / runs : null;
    const isLow = passRate !== null && passRate < FLOOR;
    return { id, name, href: scorerHref(projectId, id), scored: runs, passRate, isLow };
  });
  return { rates, since };
}

export type RuleWarning = {
  /** The rules under the floor, the lowest first, and what that means. Null: none. */
  low: { title: string; why: string; rules: RuleRate[] } | null;
  /** Which rates are not known yet. Null: each one is. */
  unknown: string | null;
};

export function ruleWarning({ rates, since }: RuleRates): RuleWarning {
  const low = rates
    .filter(({ isLow }) => isLow)
    .toSorted((a, b) => (a.passRate ?? 0) - (b.passRate ?? 0));
  const unknown = rates.filter(({ passRate }) => passRate === null).map(({ name }) => `“${name}”`);
  return {
    low:
      low.length > 0
        ? {
            title: `${low.length === 1 ? "1 rule passes" : `${low.length} rules pass`} less than ${FLOOR_TEXT} of the live tasks`,
            why: `The agent can be weak there, or the rule can be too strict. Ratel cannot know which. While a part is on, Ratel can start rounds for these rules, so first change a rule that is too strict.${since ? ` Only the tasks since ${since.toISOString().slice(0, 10)} count, when the live prompt or playbook changed.` : ""}`,
            rules: low,
          }
        : null,
    unknown:
      unknown.length > 0
        ? `The live pass rate is not known yet for ${unknown.join(", ")}. While a part is on, Ratel scores live tasks. Then this page warns you if a rule passes less than ${FLOOR_TEXT}.`
        : null,
  };
}

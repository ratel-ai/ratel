import type { ClickHouseClient } from "@clickhouse/client";
import { eq } from "drizzle-orm";
import { listPrompts } from "@/lib/catalog/agent-config/queries";
import { readsOf } from "@/lib/views/scorers/config";
import { scorersHref } from "@/lib/views/scorers/paths";
import { readToolCalls } from "@/lib/views/scorers/store";
import { type MonthBudget, monthBudget } from "./month-budget";
import type { HarnessDb } from "./queries";
import { type RuleWarning, ruleRates, ruleWarning } from "./rule-rates";
import { approvedRules } from "./rules";
import { harnessSettings } from "./schema";
import { DEFAULT_MONTHLY_LIMIT_USD, MAX_MONTHLY_LIMIT_USD, MIN_RULES } from "./thresholds";
import type { CandidateKind } from "./types";

/**
 * What a person lets Ratel improve by itself, and what it may cost in a month (ADR-0039, decision 18).
 * Both parts are off until a person turns one on. A part that is on does nothing while the project has
 * too few approved eval rules: a person can turn a rule off later.
 */

export type HarnessSettings = {
  parts: Record<CandidateKind, boolean>;
  monthlyLimitUsd: number;
  /** Since when a part is on. Null: both are off. */
  onSince: Date | null;
};

export type SettingsView = HarnessSettings & {
  budget: MonthBudget;
  /** The names of the approved eval rules. */
  rules: string[];
  /** Which rules pass too few live tasks, and which rates are not known. */
  ruleWarning: RuleWarning;
  /** The rules that read only the reply until a part is turned on, or a person saves them. */
  replyOnly: string[];
  minRules: number;
  /** Why a part cannot be on. Null: it can. */
  blocked: Record<CandidateKind, string | null>;
  /** Where a person makes and approves rules. */
  rulesHref: string;
};

export type SettingsDeps = {
  db: HarnessDb;
  client: () => Promise<ClickHouseClient>;
  enabled: (projectId: string) => Promise<boolean>;
  now: () => Date;
  /** Whether the traces of a project with no Catalog prompt share a prompt that a run can rewrite. */
  tracesSharePrompt: (projectId: string) => Promise<boolean>;
};

export async function settingsOf(projectId: string, db: HarnessDb): Promise<HarnessSettings> {
  const [row] = await db
    .select()
    .from(harnessSettings)
    .where(eq(harnessSettings.projectId, projectId));
  return {
    parts: { prompt: row?.prompt ?? false, playbook: row?.playbook ?? false },
    monthlyLimitUsd: row?.monthlyLimitUsd ?? DEFAULT_MONTHLY_LIMIT_USD,
    onSince: row?.onSince ?? null,
  };
}

export async function loadSettings(
  projectId: string,
  deps: Omit<SettingsDeps, "enabled">,
): Promise<SettingsView> {
  const { db, now } = deps;
  const [settings, budget, rules, noPrompt] = await Promise.all([
    settingsOf(projectId, db),
    monthBudget(projectId, now(), db),
    approvedRules(projectId, db),
    whyNoPrompt(projectId, deps),
  ]);
  const few = tooFewRules(rules.length);
  const warning = ruleWarning(await ruleRates(projectId, rules, now(), deps));
  return {
    ...settings,
    budget,
    rules: rules.map(({ scorer }) => scorer.name),
    ruleWarning: warning,
    replyOnly: rules.flatMap(({ scorer }) => (readsOf(scorer) === "reply" ? scorer.name : [])),
    minRules: MIN_RULES,
    blocked: { prompt: few ?? noPrompt, playbook: few },
    rulesHref: scorersHref(projectId),
  };
}

export type SettingsChange = {
  prompt?: boolean;
  playbook?: boolean;
  monthlyLimitUsd?: number;
};
export type ChangeResult =
  | { ok: true; settings: HarnessSettings }
  | {
      ok: false;
      code: "off" | "too_few_rules" | "no_prompt" | "bad_limit";
      message: string;
    };

export async function changeSettings(
  { projectId, actor, change }: { projectId: string; actor: string; change: SettingsChange },
  deps: SettingsDeps,
): Promise<ChangeResult> {
  const { db, now } = deps;
  if (!(await deps.enabled(projectId))) {
    return { ok: false, code: "off", message: "Harness is not on for this project." };
  }
  const limit = change.monthlyLimitUsd;
  if (limit !== undefined && !(limit >= 0 && limit <= MAX_MONTHLY_LIMIT_USD)) {
    const message = `The monthly limit is an amount from 0 to ${MAX_MONTHLY_LIMIT_USD} USD.`;
    return { ok: false, code: "bad_limit", message };
  }
  const before = await settingsOf(projectId, db);
  const turnsOn = (part: CandidateKind) => change[part] === true && !before.parts[part];
  const isTurnedOn = turnsOn("prompt") || turnsOn("playbook");
  const rules = isTurnedOn ? await approvedRules(projectId, db) : [];
  if (isTurnedOn) {
    const few = tooFewRules(rules.length);
    if (few) return { ok: false, code: "too_few_rules", message: few };
  }
  const noPrompt = turnsOn("prompt") ? await whyNoPrompt(projectId, deps) : null;
  if (noPrompt) return { ok: false, code: "no_prompt", message: noPrompt };

  // A rule must mean the same on a live task and in a test, where the judge reads the tool calls.
  await readToolCalls(
    rules.map(({ scorer }) => scorer),
    actor,
    db,
  );
  const parts = {
    prompt: change.prompt ?? before.parts.prompt,
    playbook: change.playbook ?? before.parts.playbook,
  };
  const isOn = parts.prompt || parts.playbook;
  const settings: HarnessSettings = {
    parts,
    monthlyLimitUsd: limit ?? before.monthlyLimitUsd,
    onSince: isOn ? (before.onSince ?? now()) : null,
  };
  const row = {
    ...parts,
    monthlyLimitUsd: settings.monthlyLimitUsd,
    onSince: settings.onSince,
    updatedBy: actor,
    updatedAt: now(),
  };
  await db
    .insert(harnessSettings)
    .values({ projectId, ...row })
    .onConflictDoUpdate({ target: harnessSettings.projectId, set: row });
  return { ok: true, settings };
}

function tooFewRules(count: number): string | null {
  if (count >= MIN_RULES) return null;
  const have = count === 0 ? "none" : `only ${count}`;
  return `Ratel needs ${MIN_RULES} approved eval rules to see if a change helps, and this project has ${have}. Make rules on the Scorers page that answer pass or fail for every task, and turn them on.`;
}

async function whyNoPrompt(
  projectId: string,
  { db, tracesSharePrompt }: Pick<SettingsDeps, "db" | "tracesSharePrompt">,
): Promise<string | null> {
  const [prompt] = await listPrompts(projectId, { status: "published" }, db);
  if (prompt || (await tracesSharePrompt(projectId))) return null;
  return "Ratel has no prompt to train: the Catalog has none, and the traces do not share one. Turn on the playbook, or add the prompt to the Catalog.";
}

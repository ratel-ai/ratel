import type { HOST_KINDS } from "@/lib/readings/trace-signals/signals/detect-host";
import type { SignalKind } from "@/lib/readings/trace-signals/view";
import {
  type Ctx,
  count,
  duration,
  type KindCopy,
  num,
  plural,
  share,
  shareText,
} from "@/lib/views/health/signals/claims-kit";

/**
 * Card copy for the run-level kinds (`detect-host.ts`, RTL-410): what each
 * claim, figure, cost line and fix says. Same house rules as
 * `claims-model.ts`: whole percents from the counts, plain words, no em dashes.
 * Each card says what it read and what it could not: none of these needs a
 * word of content.
 */

type HostKind = (typeof HOST_KINDS)[number];

const text = (m: Readonly<Record<string, unknown>>, key: string, fallback: string): string => {
  const value = m[key];
  return typeof value === "string" && value.length > 0 ? value : fallback;
};

const list = (m: Readonly<Record<string, unknown>>, key: string): string[] => {
  const value = m[key];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
};

function joined(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const GAP: Readonly<Record<string, { attribute: string; unit: string; why: string }>> = {
  agent_name: {
    attribute: "gen_ai.agent.name",
    unit: "tool calls",
    why: "Without it, one caller's misuse cannot be told from another's.",
  },
  run_attrs: {
    attribute: "ratel.run.*",
    unit: "runs",
    why: "Without it, a run that failed on its own may read as one that worked.",
  },
};

export const HOST_COPY: Pick<Record<SignalKind, (c: Ctx) => KindCopy>, HostKind> = {
  release_failing: ({ m, period }) => {
    const version = text(m, "version", "this release");
    const best = text(m, "bestVersion", "the best release");
    const bestK = num(m, "bestK");
    const against =
      bestK > 0
        ? `against ${shareText(bestK, num(m, "bestN"), num(m, "bestShare"))} on ${best}`
        : `while no run on ${best} failed`;
    return {
      parts: [
        `Runs on ${version} fail ${shareText(num(m, "k"), num(m, "n"), num(m, "share"))} of the time, ${against}.`,
      ],
      figure: share(
        num(m, "share"),
        `${count(num(m, "k"))} of ${count(num(m, "n"))} runs`,
        num(m, "k"),
        num(m, "n"),
      ),
      cost: `${plural(num(m, "k"), "run", "runs")} on ${version} failed ${period}. A run fails when its last step (a model or tool call) failed, its root span errored or its ratel.run.outcome said so.`,
      fix: `Compare what changed between ${best} and ${version}, starting with the failed runs below.`,
      caveat: "Read from service.version on each run's root span.",
    };
  },
  caller_misuse: ({ m, a, name, period }) => {
    const agent = text(m, "agent", "one agent");
    const errorType = text(m, "errorType", "");
    const mostly =
      errorType && num(m, "errorShare") >= 0.5 ? ` Most of them were ${errorType} errors.` : "";
    return {
      parts: [
        { chip: a },
        num(m, "othersK") > 0
          ? ` fails ${shareText(num(m, "k"), num(m, "n"), num(m, "share"))} of the time when ${agent} calls it, against ${shareText(num(m, "othersK"), num(m, "othersN"), num(m, "othersShare"))} for other agents.`
          : ` fails ${shareText(num(m, "k"), num(m, "n"), num(m, "share"))} of the time when ${agent} calls it, and never for other agents.`,
      ],
      figure: share(
        num(m, "share"),
        `${count(num(m, "k"))} of ${count(num(m, "n"))} calls`,
        num(m, "k"),
        num(m, "n"),
      ),
      cost: `${plural(num(m, "k"), "call", "calls")} by ${agent} failed ${period}.${mostly}`,
      fix: `Make ${name(a)}'s description and input schema say what ${agent} gets wrong.`,
    };
  },
  tool_mostly_failing: ({ m, a, name, period }) => {
    const errorType = text(m, "errorType", "");
    return {
      parts: [
        { chip: a },
        ` fails on ${shareText(num(m, "k"), num(m, "n"), num(m, "share"))} of its calls.`,
      ],
      figure: share(
        num(m, "share"),
        `${count(num(m, "k"))} of ${count(num(m, "n"))} calls`,
        num(m, "k"),
        num(m, "n"),
      ),
      cost: errorType
        ? `${plural(num(m, "k"), "call", "calls")} failed ${period}, most often with ${errorType}.`
        : `${plural(num(m, "k"), "call", "calls")} failed ${period}.`,
      fix: `Check ${name(a)}'s precondition and description: agents call it when it cannot work.`,
    };
  },
  gave_up_after_failure: ({ m, period }) => {
    const minutes = Math.round(num(m, "withinMs", 900_000) / 60_000);
    return {
      parts: [
        `After ${shareText(num(m, "k"), num(m, "n"), num(m, "share"))} of failed runs, nobody tried again within ${minutes} minutes.`,
      ],
      figure: share(
        num(m, "share"),
        `${count(num(m, "k"))} of ${count(num(m, "n"))} failed runs`,
        num(m, "k"),
        num(m, "n"),
      ),
      cost: `${plural(num(m, "lastInConversation"), "failed run was", "failed runs were")} the last of their conversation ${period}, and ${plural(num(m, "recovered"), "was", "were")} followed by a run that worked.`,
      fix: "Look at how these runs failed. The person stopped there.",
      caveat: "Read from the conversation id each run sends, never from its words.",
    };
  },
  stalled_calls: ({ m, a, name, period }) => ({
    parts: [
      { chip: a },
      ` usually takes ${duration(num(m, "medianMs"))}, but ${plural(num(m, "k"), "call", "calls")} took over ${duration(num(m, "barMs"))}.`,
    ],
    figure: {
      value: num(m, "k"),
      unit: "count",
      display: count(num(m, "k")),
      raw: `${count(num(m, "k"))} of ${count(num(m, "n"))} calls`,
    },
    cost: `The calls that hung took ${duration(num(m, "stalledMs"))} in all ${period}, the longest ${duration(num(m, "maxMs"))}.`,
    fix: `Look for a lock or a slow dependency behind ${name(a)}. Its typical call is quick, so the wait is not its job.`,
    caveat: "Tools built to wait (a long-poll such as wait_for_chat) are left out.",
  }),
  telemetry_gap: ({ m }) => {
    const gap = GAP[text(m, "gap", "run_attrs")] ?? GAP.run_attrs!;
    const versions = list(m, "versions");
    return {
      parts: [
        `${shareText(num(m, "k"), num(m, "n"), num(m, "share"))} of ${gap.unit} arrive without ${gap.attribute}.`,
      ],
      figure: share(
        num(m, "share"),
        `${count(num(m, "k"))} of ${count(num(m, "n"))} ${gap.unit}`,
        num(m, "k"),
        num(m, "n"),
      ),
      cost:
        versions.length > 0
          ? `${joined(versions)} ${versions.length === 1 ? "sends" : "send"} it on few or none. ${gap.why}`
          : gap.why,
      fix: `Send ${gap.attribute} from every release.`,
    };
  },
};

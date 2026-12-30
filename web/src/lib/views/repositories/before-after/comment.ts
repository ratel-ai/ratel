import type { CaseStatus, CompareRefusal, Comparison } from "@/lib/views/evals/domain/compare";
import { costText, type FigureComparison, timeText } from "@/lib/views/evals/domain/run-figures";
import { runHref } from "@/lib/views/evals/paths";
import type { AgentChange } from "./agents";
import {
  type Check,
  type CheckRun,
  noBuildReason,
  noImageReason,
  notPreparedReason,
  preparingReason,
  short,
} from "./check";

/**
 * The PR comment of a check, as Markdown: one per pull request, rewritten at each state (RTL-413).
 * It names the agents the change changes and what changed in each (RAT-2216), says what Ratel
 * does once a release or deploy runs the code (a merge alone ships nothing), and, only when the
 * change has evals, their before/after. A check with an image and no changed agent has the evals
 * only. It holds agent, eval and case names, file paths, pass counts, the cost and the time of one
 * run of the agent, the reasons of the selection and links to Ratel,
 * never the content of a row, a trace or a prompt: a pull request can be public. The port adds
 * the hidden marker that finds the comment again (`commentMarkerOf`).
 */

/**
 * The marker of a project's comment: several projects can link one repository, and each keeps its
 * own comment on the pull request.
 */
export const commentMarkerOf = (projectId: string) => `before-after:${projectId}`;

/** The changed cases the comment lists, at most. */
export const MAX_CHANGED_CASES = 10;

/** The comparison of the two runs of an eval, with the cost and the time of one run of the agent. */
export type RunComparison = Comparison & {
  /** `variants`: a run with more than one. A mean over two models says nothing, so it has none. */
  figures: FigureComparison | { variants: number };
};

/** Each run's comparison, by eval id: a comparison, why there is none, or null (not ended). */
export type Comparisons = Readonly<Record<string, RunComparison | CompareRefusal | null>>;

export type CommentLinks = {
  /** The app's public origin, `https://app.ratel.sh`. */
  origin: string;
};

type OverallVerdict = Comparison["verdict"];

export function renderComment(check: Check, comparisons: Comparisons, links: CommentLinks): string {
  const title = `### Ratel · \`${short(check.headSha)}\``;
  const evals = hasEvals(check)
    ? ["", "#### 🧪 Evals", "", ...body(check, comparisons, links)]
    : [];
  const changed = check.selection?.agents ?? [];
  // With no agent to name, the evals of the image are all there is to say.
  const agents = changed.length > 0 ? ["", ...agentLines(changed), "", nextLine(check, links)] : [];
  return [title, ...agents, ...evals, "", footer(check)].join("\n");
}

/** The evals section shows only when the change has evals to run, ran some, or the comment named some. */
const hasEvals = ({ runs, selection }: Check) =>
  runs.length > 0 || (selection?.evals ?? []).length > 0 || selection?.evalsBefore === true;

/** Code files a line names, at most. */
const MAX_FILES = 2;

function agentLines(agents: readonly AgentChange[]): string[] {
  return [
    `🤖 **${count(agents.length, "agent")} changed**`,
    ...agents.map((agent) => {
      const where = agent.folder ? `\`${code(agent.folder)}\`` : "repo root";
      return `- **${text(agent.name)}** (${where}): ${whatChanged(agent).join(", ")}`;
    }),
  ];
}

/** What changed in one agent, only what the diff shows. Paths are relative to the agent's folder. */
function whatChanged(agent: AgentChange): string[] {
  const inFolder = (path: string) => `\`${code(relative(path, agent.folder))}\``;
  const parts: string[] = [];
  if (agent.prompts.length > 0) {
    parts.push(
      `${plural(agent.prompts.length, "prompt")} ${agent.prompts.map(inFolder).join(", ")}`,
    );
  }
  if (agent.tools.length > 0) {
    const names = agent.tools.map((tool) => `\`${code(tool)}\``).join(", ");
    parts.push(`${plural(agent.tools.length, "tool")} ${names}`);
  }
  if (agent.model?.to) {
    parts.push(`model \`${code(agent.model.from)}\` → \`${code(agent.model.to)}\``);
  } else if (agent.model) {
    parts.push(`model line \`${code(agent.model.from)}\``);
  }
  if (agent.files.length > 0) {
    const shown = agent.files.slice(0, MAX_FILES).map(inFolder).join(", ");
    const more = agent.files.length - MAX_FILES;
    parts.push(`code in ${shown}${more > 0 ? ` +${more} more` : ""}`);
  }
  return parts;
}

/** A path inside the agent's folder without the folder: the line already names it. */
function relative(path: string, folder: string): string {
  const prefix = folder ? `${folder.replace(/\/+$/, "")}/` : "";
  return prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

const capital = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

const plural = (n: number, word: string) => (n === 1 ? word : `${word}s`);

/** A merge ships nothing: Ratel compares versions once a release or a deploy runs the code. */
function nextLine(check: Check, links: CommentLinks): string {
  return `🚢 **A merge is not a deploy.** Once a release or deploy runs this code, Ratel compares it with the previous version (errors, cost, quality) in [Agent health](${links.origin}/project/${check.projectId}/health).`;
}

function body(check: Check, comparisons: Comparisons, links: CommentLinks): string[] {
  const commit = `\`${short(check.headSha)}\``;
  switch (check.state) {
    case "waiting_image":
      if (check.sourceBuildId) {
        return [
          `⏳ Ratel builds the image of \`${short(check.headSha)}\`. It runs the evals when the build is ready: [build](${buildUrl(check, links)}).`,
          ...selected(check),
        ];
      }
      if (check.reason === preparingReason(short(check.headSha))) {
        return [
          `⏳ ${preparingReason(commit)}. The evals start when it is ready.`,
          ...selected(check),
        ];
      }
      return [
        `⏳ Ratel waits for the image of \`${short(check.headSha)}\`. It runs the evals when \`ratel push --ci\` sends that commit.`,
        ...selected(check),
      ];
    case "running":
      return [
        `▶️ Ratel runs ${count(check.runs.length, "eval")} on \`${short(check.baseSha)}\` (before) and \`${short(check.headSha)}\` (after).`,
        "",
        ...evalTable(check, comparisons, links),
        ...otherBuildFailed(check, links),
      ];
    case "done":
      return done(check, comparisons, links);
    case "skipped":
      return [`⏭️ Skipped: ${sentence(check.reason ?? "nothing to run")}`];
    case "timed_out":
      if (check.sourceBuildId) {
        return [
          `⌛ ${capital(noBuildReason(commit))}. [Read the build](${buildUrl(check, links)}).`,
        ];
      }
      if (check.reason === notPreparedReason(short(check.headSha))) {
        return [`⌛ ${capital(notPreparedReason(commit))}.`];
      }
      return [
        `⌛ ${capital(noImageReason(commit))}.`,
        `If your CI never runs \`ratel push --ci\`, [set it up](${settingsUrl(check, links)}).`,
      ];
    case "failed":
      if (check.sourceBuildId) {
        return [
          `❌ The build on Ratel of \`${short(check.headSha)}\` failed: ${sentence(check.reason ?? "unknown error")} [Read the build](${buildUrl(check, links)}).`,
        ];
      }
      return [
        `❌ Ratel could not run the before/after: ${sentence(check.reason ?? "unknown error")}`,
      ];
  }
}

/** A reason as the end of a sentence: one period, also when the reason has its own. */
function sentence(reason: string): string {
  return `${text(reason.replace(/\.+$/, ""))}.`;
}

function done(check: Check, comparisons: Comparisons, links: CommentLinks): string[] {
  const verdict = overall(check.runs.map((run) => comparisons[run.evalId] ?? null));
  const lines = [
    `**Verdict: ${verdict}** · ${count(check.runs.length, "eval")} on this change, \`${short(check.baseSha)}\` → \`${short(check.headSha)}\``,
    "",
    ...evalTable(check, comparisons, links),
  ];
  const changed = changedCases(check.runs, comparisons);
  if (changed.length > 0) {
    lines.push(
      "",
      `**Changed cases**${changed.length > MAX_CHANGED_CASES ? ` (the first ${MAX_CHANGED_CASES})` : ""}`,
      "",
      "| Eval | Case | Before | After |",
      "|---|---|---|---|",
      ...changed
        .slice(0, MAX_CHANGED_CASES)
        .map((one) => `| ${cell(one.eval)} | ${cell(one.name)} | ${one.before} | ${one.after} |`),
    );
  }
  const untested = check.selection?.untestedTools ?? [];
  if (untested.length > 0) {
    lines.push(
      "",
      `Untested tools: ${untested.map((tool) => `\`${code(tool)}\``).join(", ")}. The change touches them, and no eval uses them.`,
    );
  }
  lines.push(...otherBuildFailed(check, links));
  return lines;
}

/** A change can touch two agents. When the build of one failed, its evals are not in the table. */
function otherBuildFailed(check: Check, links: CommentLinks): string[] {
  const id = check.selection?.failedBuildId;
  if (!id) return [];
  return [
    "",
    `⚠️ The build of another agent failed, so its evals did not run. [Read the build](${buildUrl({ ...check, sourceBuildId: id }, links)}).`,
  ];
}

/** The selected evals with the reason of each, before any run. */
function selected(check: Check): string[] {
  const evals = check.selection?.evals ?? [];
  if (evals.length === 0) return [];
  return [
    "",
    "| Eval | Why it runs |",
    "|---|---|",
    ...evals.map((one) => `| ${cell(one.name)} | ${cell(one.reasons.join("; "))} |`),
  ];
}

function evalTable(check: Check, comparisons: Comparisons, links: CommentLinks): string[] {
  const reasons = new Map((check.selection?.evals ?? []).map((one) => [one.id, one.reasons]));
  return [
    "| Eval | Before | After | Cost | Time | Why it runs |",
    "|---|---|---|---|---|---|",
    ...check.runs.map((run) => {
      const comparison = comparisons[run.evalId] ?? null;
      const [before, after] = scores(run, comparison);
      const url = compareUrl(check, run, links);
      const [cost, time] = figures(run, comparison, url);
      const name = url ? `[${cell(run.eval)}](${url})` : cell(run.eval);
      const why = run.error ? `not run: ${run.error}` : (reasons.get(run.evalId) ?? []).join("; ");
      return `| ${name} | ${before} | ${after} | ${cost} | ${time} | ${cell(why)} |`;
    }),
    "",
    ...(Object.values(comparisons).some((one) => one?.ok && "variants" in one.figures)
      ? ["An eval with variants has no one cost or time: its run page shows each variant.", ""]
      : []),
    "<sub>Cost: the mean cost of one run of the agent, as the agent reports it. Time: the median time of one run.</sub>",
  ];
}

/** The passing cases of each side, `3/5`; `…` while a run goes on. */
function scores(run: CheckRun, comparison: Comparison | CompareRefusal | null): [string, string] {
  if (run.error) return ["—", "—"];
  if (!comparison) return ["…", "…"];
  if (!comparison.ok) return ["—", "—"];
  const side = (pick: "baseline" | "candidate") => {
    const present = comparison.cases.filter((one) => one[pick] !== null);
    const passed = present.filter((one) => one[pick]?.status === "pass").length;
    return `${passed}/${present.length}`;
  };
  return [side("baseline"), side("candidate")];
}

/** The cost and the time of one run of the agent, before and after; `…` while a run goes on. */
function figures(
  run: CheckRun,
  comparison: Comparisons[string],
  url: string | null,
): [string, string] {
  if (run.error) return ["—", "—"];
  if (!comparison) return ["…", "…"];
  if (!comparison.ok) return ["—", "—"];
  if ("variants" in comparison.figures) {
    const variants = count(comparison.figures.variants, "variant");
    const cell = url ? `[${variants}](${url})` : variants;
    return [cell, cell];
  }
  return [costText(comparison.figures), timeText(comparison.figures)];
}

/** Worst first: a regression anywhere is the verdict. */
function overall(comparisons: ReadonlyArray<Comparison | CompareRefusal | null>): OverallVerdict {
  const verdicts = comparisons.map((one) => (one?.ok ? one.verdict : "inconclusive"));
  if (verdicts.includes("regressed")) return "regressed";
  if (verdicts.includes("inconclusive")) return "inconclusive";
  if (verdicts.includes("improved")) return "improved";
  return "unchanged";
}

type ChangedCase = { eval: string; name: string; before: string; after: string };

function changedCases(runs: readonly CheckRun[], comparisons: Comparisons): ChangedCase[] {
  const changed: ChangedCase[] = [];
  for (const run of runs) {
    const comparison = comparisons[run.evalId];
    if (!comparison?.ok) continue;
    for (const one of comparison.cases) {
      if (one.change === "unchanged" || one.change === "excluded") continue;
      changed.push({
        eval: run.eval,
        name: one.name,
        before: status(one.baseline?.status),
        after: status(one.candidate?.status),
      });
    }
  }
  return changed;
}

const STATUS: Record<CaseStatus, string> = {
  pass: "✅ pass",
  fail: "❌ fail",
  invalid: "⚠️ invalid",
};
const status = (value: CaseStatus | undefined) => (value ? STATUS[value] : "—");

function footer(check: Check): string {
  const agents = check.selection?.agents ?? [];
  const when = agents.length > 0 ? "change an agent" : "send an image with evals to run";
  return `<sub>Ratel comments on PRs that ${when} · PR #${check.pullRequest} · check \`${check.id}\`</sub>`;
}

/**
 * The run page of the after run, compared with the before run, or null until both runs exist.
 * Straight to the page: an old address would need a redirect, one hop more for each reader.
 */
export function compareUrl(
  check: Pick<Check, "projectId">,
  run: Pick<CheckRun, "evalId" | "before" | "after">,
  links: CommentLinks,
): string | null {
  if (!run.before || !run.after) return null;
  return `${links.origin}${runHref(check.projectId, run.evalId, run.after)}?against=${run.before}`;
}

/** The build page of the check's source build (`buildPageHref` of the console). */
function buildUrl(check: Check, links: CommentLinks) {
  return `${links.origin}/project/${check.projectId}/sandbox-builds/${encodeURIComponent(check.sourceBuildId ?? "")}`;
}

function settingsUrl(check: Check, links: CommentLinks) {
  return `${links.origin}/project/${check.projectId}/settings/repositories`;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Text a customer named (an eval, a case, a reason) as plain text on one line: no Markdown, no
 * HTML, no mention that would notify someone, no autolink. The cut comes before the escape, so
 * no escape is cut in half.
 */
function text(value: string): string {
  return (
    value
      .replace(/[\r\n]+/g, " ")
      .slice(0, 200)
      .replace(/&/g, "&amp;")
      .replace(/[\\`*_[\]|#~]/g, (char) => `\\${char}`)
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/@/g, "@\u200b")
      // `owner/repo#1` and `#1` would link an issue: the space keeps it text.
      .replace(/#/g, "#\u200b")
      // A bare URL, a `www.` address and `GH-1` would be links: the space keeps them text.
      .replace(/:\/\//g, ":\u200b//")
      .replace(/\bwww\./gi, (www) => `${www.slice(0, 3)}\u200b.`)
      .replace(/\bGH-(?=\d)/gi, (gh) => `${gh.slice(0, 2)}\u200b-`)
  );
}

const cell = text;

/** Inside backticks: only the backtick itself breaks out. */
const code = (value: string) =>
  value
    .replace(/[\r\n]+/g, " ")
    .replace(/`/g, "'")
    .replace(/@/g, "@\u200b")
    .slice(0, 100);

import { formatInteger, formatMoney, formatPercent } from "@/lib/synthesis/traces/v2/format";
import { errorTone, evalTone, HEALTH_LINES, p95Tone } from "../topology-view";
import type { MapLine, MapSystem, SystemsMap } from "./model";

/** The words of the isometric map: the rows of a name, the card of a system and of a line. */

export interface CardFact {
  label: string;
  text: string;
  /** `look`: past its red line. `none`: there is no value. */
  tone: "plain" | "look" | "none";
}

const NO_VALUE = "–";

/** The second row of a name: why the system needs a look, and for all others how busy it is. */
export function valueText(system: MapSystem): string {
  if (system.reason === "failures") return `${formatPercent(system.errorRate)} failed`;
  if (system.reason === "time") return msText(system.p95Ms ?? 0);
  if (system.reason === "evals") return `${formatPercent(system.evals?.correct)} of evals pass`;
  return volumeText(system);
}

/** The third row: the facts that the second one leaves out. Empty for an MCP client. */
export function factsText(system: MapSystem): string {
  if (system.kind === "client") return "";
  return [
    system.reason === null ? null : volumeText(system),
    system.costUsd === null ? null : formatMoney(system.costUsd),
    system.reason === "time" || system.p95Ms === null ? null : msText(system.p95Ms),
    system.reason === "failures" ? null : `${formatPercent(system.errorRate)} failed`,
  ]
    .filter((text) => text !== null)
    .join(" · ");
}

/** "1,270 runs" or "84 calls": agents, workflows and tasks run; the others are called. */
export function volumeText({ count, unit }: Pick<MapSystem, "count" | "unit">): string {
  return `${formatInteger(count)} ${unit}${count === 1 ? "" : "s"}`;
}

/** What a button on the map is called. */
export function accessibleName(system: MapSystem): string {
  const words = `${system.name}, ${valueText(system)}`;
  return system.unhealthy ? `${words}, needs a look` : words;
}

/** One sentence: why a system needs a look. Null when it does not. */
export function reasonSentence(system: MapSystem): string | null {
  if (system.reason === "failures")
    return `${formatPercent(system.errorRate)} of ${volumeText(system)} failed. The line is ${formatPercent(HEALTH_LINES.errorRate.failing)}.`;
  if (system.reason === "time")
    return `The slowest 5% take ${msText(system.p95Ms ?? 0)} or more. The line is ${msText(HEALTH_LINES.p95Ms.failing).replace(".0", "")}.`;
  if (system.reason === "evals" && system.evals)
    return `${formatPercent(system.evals.correct)} of ${formatInteger(system.evals.cases)} evals pass. The line is ${formatPercent(HEALTH_LINES.evals.watch)}.`;
  return null;
}

/** The four facts of a card. None for an MCP client and for "+N more". */
export function cardFacts(system: MapSystem): CardFact[] {
  if (system.kind === "client" || system.folded) return [];
  const { errorRate, costUsd, p95Ms, evals } = system;
  const fact = (label: string, text: string | null, look = false): CardFact => ({
    label,
    text: text ?? NO_VALUE,
    tone: text === null ? "none" : look ? "look" : "plain",
  });
  return [
    fact("Failures", formatPercent(errorRate), errorTone(errorRate) === "failing"),
    fact("Cost", costUsd === null ? null : formatMoney(costUsd)),
    fact("p95 time", p95Ms === null ? null : msText(p95Ms), p95Tone(p95Ms) === "failing"),
    fact(
      "Evals",
      evals &&
        `${formatPercent(evals.correct)} · ${formatInteger(evals.cases)} case${evals.cases === 1 ? "" : "s"}`,
      evalTone(evals) === "failing",
    ),
  ];
}

/** "825 calls, 3 errors" or "128 handoffs". */
export function lineText({ kind, count, errors }: MapLine): string {
  if (kind === "handoff") return counted(count, "handoff");
  return errors === null
    ? counted(count, "call")
    : `${counted(count, "call")}, ${counted(errors, "error")}`;
}

/** The systems whose name has the words, also inside "+N more". None for a blank query. */
export function matchingSystems(map: Pick<SystemsMap, "systems">, query: string): MapSystem[] {
  const words = query.trim().toLowerCase();
  if (!words) return [];
  return map.systems.filter(({ name, folded }) =>
    (folded?.map((node) => node.name) ?? [name]).some((one) => one.toLowerCase().includes(words)),
  );
}

function msText(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

function counted(count: number, noun: string): string {
  return `${formatInteger(count)} ${noun}${count === 1 ? "" : "s"}`;
}

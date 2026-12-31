import type { ReactNode } from "react";
import type { CardEvidenceData, EvidencePlan } from "@/lib/views/home/card-evidence";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";
import { traceHref } from "@/lib/views/scorers/paths";

/** The words around the evidence of a card, in both looks: its title, one fact and its link. */

/** The page that shows the evidence in full, when the evidence itself has no link to it. */
export function linkOf(
  projectId: string,
  data: CardEvidenceData | null,
): { href: string; label: string; note?: string } | null {
  if (data?.kind === "run") {
    const { run, moreSteps } = data;
    return {
      href: traceHref(projectId, run.traceId),
      label: "Open the run",
      ...(moreSteps > 0
        ? { note: `${moreSteps} more ${moreSteps === 1 ? "step" : "steps"} in the run` }
        : {}),
    };
  }
  return data?.kind === "eval" ? { href: data.href, label: "Open the eval run" } : null;
}

/** The name that the project gives the thing, once it is read; the card's own word until then. */
export function titleOf(plan: EvidencePlan, data: CardEvidenceData | null): string {
  switch (data?.kind) {
    case "eval":
      return data.name;
    case "fix":
      return data.title;
    case "run":
      return data.run.title;
    case "runs":
      // The runs that are there: the card can name one that is gone.
      return `${data.runs.length} ${data.runs.length === 1 ? "run" : "runs"}`;
    default:
      return plan.title;
  }
}

/** One fact at the right of the title, only from what was read. */
export function factOf(data: CardEvidenceData | null): ReactNode {
  switch (data?.kind) {
    case "chart":
      return "Last 7 days";
    case "alert":
      return data.chart ? "Last 7 days" : null;
    case "fix":
      return data.versions;
    case "run":
      return <Ago at={data.run.startedAt} />;
    case "runs": {
      const failed = data.runs.filter((run) => run.failed).length;
      return failed > 0 ? `${failed} failed` : null;
    }
    case "eval":
      return data.running ? "Runs now" : <Ago at={data.at} />;
    default:
      return null;
  }
}

function Ago({ at }: { at: string }) {
  return (
    <time dateTime={at} suppressHydrationWarning>
      {relativeTimeLabel(new Date(at), new Date())}
    </time>
  );
}

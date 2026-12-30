import type { CardEvidenceData, EvidencePlan } from "@/lib/views/home/card-evidence";
import { AlertEvidence, ChartEvidence } from "./ChartEvidence";
import { EvalEvidence } from "./EvalEvidence";
import { RunEvidence, RunsEvidence } from "./RunEvidence";

export { LiveRuns } from "./ChartEvidence";

/**
 * The evidence that is read from the project, but for the change of a fix. Its own file: an MCP App
 * view has no reader, so its build leaves these drawings out (`mcp-apps/scripts/build.mts`).
 */
export function ReadBody({
  projectId,
  data,
  facts,
}: {
  projectId: string;
  data: CardEvidenceData;
  facts: EvidencePlan["facts"];
}) {
  switch (data.kind) {
    case "chart":
      return <ChartEvidence projectId={projectId} data={data} />;
    case "alert":
      return <AlertEvidence data={data} facts={facts} />;
    case "run":
      return <RunEvidence data={data} />;
    case "runs":
      return <RunsEvidence projectId={projectId} runs={data.runs} />;
    case "eval":
      return <EvalEvidence data={data} />;
    case "fix":
      return null;
  }
}

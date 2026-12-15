import type { OnboardingStepId } from "@/lib/console/onboarding/flow/steps";
import { AlertStep } from "./alert";
import { BackfillStep } from "./backfill";
import { DashboardsStep } from "./dashboards";
import { EvalsStep } from "./evals";
import { GitHubStepPanel } from "./github";
import { NameStep } from "./name";
import { SampleStep } from "./sample";
import { SandboxStep } from "./sandbox";
import { ScorerStep } from "./scorer";
import { SlackStepPanel } from "./slack";
import { TracesStep } from "./traces";
import type { StepPanel } from "./types";

export type { StepPanel, StepPanelProps } from "./types";

/**
 * One panel per onboarding step, shown by `/onboarding/<projectId>?step=<id>`. A step's panel
 * lives in its own file here.
 */
export const STEP_PANELS: Readonly<Record<OnboardingStepId, StepPanel>> = {
  name: NameStep,
  traces: TracesStep,
  backfill: BackfillStep,
  sample: SampleStep,
  scorer: ScorerStep,
  alert: AlertStep,
  slack: SlackStepPanel,
  dashboards: DashboardsStep,
  github: GitHubStepPanel,
  sandbox: SandboxStep,
  evals: EvalsStep,
};

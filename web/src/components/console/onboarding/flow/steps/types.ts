import type { ReactNode } from "react";
import type { OnboardingStepId, StepState } from "@/lib/console/onboarding/flow/steps";
import type { OrgLimitView } from "@/lib/platform/entitlements";

/** What a step's panel gets from the page: the project, the step's state and where it is done. */
export type StepPanelProps = {
  project: { id: string; name: string; slug: string };
  organization: OrgLimitView & { id: string; slug: string };
  step: { id: OnboardingStepId; state: StepState };
  /** The console page where this step is done (`stepHref`). */
  consoleHref: string;
  /** This server's public address, and its OTLP traces endpoint. */
  ratelUrl: string;
  ingestUrl: string;
  /** Prototype: how the github and slack panels look before and after they connect. */
  panelStyle?: "preview" | "inline" | "combo";
};

/** A step's panel. A server component: it may read (the backfill step reads its imports). */
export type StepPanel = (props: StepPanelProps) => ReactNode | Promise<ReactNode>;

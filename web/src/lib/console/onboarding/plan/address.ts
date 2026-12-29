import { projectRoot } from "@/lib/console/navigation";
import { stepHref } from "@/lib/console/onboarding/flow/guidance";
import { isOnboardingStep, type OnboardingStepId } from "@/lib/console/onboarding/flow/steps";
import type { Setup } from "./setup";

/** Opens the edition's importer on the traces card: `/project/<id>?import=runs`. */
export const IMPORT_PARAM = "import";
export const IMPORT_VALUE = "runs";

/** The steps that a person put off at `/onboarding` on this visit: `?passed=<id>`, one for each. */
export const PASSED_PARAM = "passed";

/** What an install adds to the address it comes back to: it goes on to the new one. */
const KEPT = ["installed", "slack", "reason"] as const;

/** The steps that never had a page in the project: they lead to its Overview. */
const ON_OVERVIEW: ReadonlySet<OnboardingStepId> = new Set(["name", "sample", "traces"]);

/**
 * Where an address of the onboarding from before the cards leads (`/onboarding/<projectId>?step=`):
 * the Overview while its card asks for that step, else the page of the console that does it.
 */
export function stepAddress(
  query: Readonly<Record<string, string | string[] | undefined>>,
  ids: { projectId: string; organizationSlug: string },
  setup: Pick<Setup, "front"> | null,
): string {
  const one = (name: string) => {
    const value = query[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const overview = projectRoot(ids.projectId);
  const step = one("step");
  const kept = new URLSearchParams(
    KEPT.flatMap((name) => {
      const value = one(name);
      return value ? [[name, value]] : [];
    }),
  );
  const front = setup?.front?.covers ?? [];
  let path = overview;
  if (step === "backfill") {
    // The importer opens on the traces card; later it is on Agent health.
    if (front.includes("traces")) kept.set(IMPORT_PARAM, IMPORT_VALUE);
    else path = `${overview}/health`;
  } else if (isOnboardingStep(step) && !ON_OVERVIEW.has(step) && !front.includes(step)) {
    path = stepHref(step, ids);
  }
  return kept.size > 0 ? `${path}?${kept}` : path;
}

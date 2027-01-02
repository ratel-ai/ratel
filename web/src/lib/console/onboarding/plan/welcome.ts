import type { OnboardingPlanPort, OnboardingWelcomeInput } from "@/lib/contracts/onboarding-plan";
import { getLogger } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";
import { inTime } from "./in-time";

/**
 * The fields that an edition adds to the welcome card: read from the form, checked before the
 * project is made and kept after it. A failure of the edition never stops a person.
 */

const logger = getLogger("onboarding/welcome");

/** The core's own fields: an edition does not read them, and names none of its own like them. */
const CORE_FIELDS = new Set(["name", "organizationId", "workspaceName"]);
const MAX_FIELDS = 32;
const MAX_LENGTH = 2_000;

type Who = Pick<OnboardingWelcomeInput, "organization" | "externalId">;

export async function checkWelcomeFields(
  port: OnboardingPlanPort | undefined,
  who: Who,
  form: FormData,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!port?.checkWelcome) return { ok: true };
  try {
    return await inTime(port.checkWelcome({ ...who, values: welcomeValues(form) }));
  } catch (error) {
    report(error, "check");
    return { ok: true };
  }
}

export async function keepWelcomeFields(
  port: OnboardingPlanPort | undefined,
  who: Who,
  form: FormData,
  project: { id: string; name: string },
): Promise<void> {
  try {
    // Too slow, it goes on alone: the project exists, and its key shows only in this answer.
    const kept = port?.projectCreated?.({ ...who, values: welcomeValues(form), project });
    if (kept) await inTime(kept);
  } catch (error) {
    report(error, "keep");
  }
}

/** The edition's fields of the form: text only, a few of them, none of React's own. */
function welcomeValues(form: FormData): Record<string, string> {
  return Object.fromEntries(
    [...form.entries()]
      .filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" && !CORE_FIELDS.has(entry[0]) && !entry[0].startsWith("$"),
      )
      .slice(0, MAX_FIELDS)
      .map(([name, value]) => [name, value.slice(0, MAX_LENGTH)]),
  );
}

function report(error: unknown, part: "check" | "keep"): void {
  logger.error({ err: error, part }, "onboarding_welcome_fields_failed");
  reportServerException(error, "system:onboarding", { operation: `onboarding_welcome_${part}` });
}

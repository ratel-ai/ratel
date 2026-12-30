"use server";

import { revalidatePath } from "next/cache";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getLogger } from "@/lib/platform/logger";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { harnessHref } from "@/lib/views/harness/paths";
import {
  type ChangeSettingsAnswer,
  type ChangeSettingsInput,
  changeSettingsAsMember,
} from "@/lib/views/harness/settings-as-member";
import {
  markLiveAsMember,
  type ShipCandidateAnswer,
  type ShipCandidateInput,
  shipCandidateAsMember,
  takeBackAsMember,
  withdrawPlaybookAsMember,
} from "@/lib/views/harness/ship-as-member";
import {
  type MeasureInput,
  measurePartsAsMember,
  type StartHarnessAnswer,
  type StartHarnessInput,
  startHarnessRunAsMember,
} from "@/lib/views/harness/start-as-member";
import { liveSettingsDeps, liveShipDeps, liveStartDeps } from "@/lib/views/harness/wiring";

const logger = getLogger("harness/actions");

async function memberScope(projectId: string) {
  const scope = await findProjectScope(projectId);
  return (
    scope && {
      projectId: scope.project.id,
      organizationId: scope.organization.id,
      userId: scope.user.externalId,
    }
  );
}

/** Starts a run (ADR-0039), as `start_harness_run`. The switch is checked by the start itself. */
export async function startHarnessRunAction(input: StartHarnessInput): Promise<StartHarnessAnswer> {
  try {
    const answer = await startHarnessRunAsMember(input, {
      findScope: memberScope,
      isRestricted: isRestrictedBySupportSession,
      start: liveStartDeps,
    });
    if (answer.ok) revalidatePath(harnessHref(input.projectId));
    return answer;
  } catch (err) {
    logger.error({ err, project_id: input?.projectId }, "harness_run_start_failed");
    return { ok: false, message: "The run did not start. Try again." };
  }
}

/** Measures what each part adds to the overall score, as `measure_harness_parts`. */
export async function measureHarnessPartsAction(input: MeasureInput): Promise<StartHarnessAnswer> {
  try {
    const answer = await measurePartsAsMember(input, {
      findScope: memberScope,
      isRestricted: isRestrictedBySupportSession,
      start: liveStartDeps,
    });
    if (answer.ok) revalidatePath(harnessHref(input.projectId), "layout");
    return answer;
  } catch (err) {
    logger.error({ err, project_id: input?.projectId }, "harness_measurement_start_failed");
    return { ok: false, message: "The measurement did not start. Try again." };
  }
}

/** Turns a part on or off, or changes the monthly limit, as `change_harness_settings`. */
export async function changeHarnessSettingsAction(
  input: ChangeSettingsInput,
): Promise<ChangeSettingsAnswer> {
  try {
    const answer = await changeSettingsAsMember(input, {
      findScope: memberScope,
      isRestricted: isRestrictedBySupportSession,
      settings: liveSettingsDeps,
    });
    if (answer.ok) revalidatePath(harnessHref(input.projectId), "layout");
    return answer;
  } catch (err) {
    logger.error({ err, project_id: input?.projectId }, "harness_settings_failed");
    return { ok: false, message: "The settings did not change. Try again." };
  }
}

/** Approves and ships a candidate, as `approve_harness_candidate`. */
export async function shipHarnessCandidateAction(
  input: ShipCandidateInput,
): Promise<ShipCandidateAnswer> {
  try {
    const answer = await shipCandidateAsMember(input, {
      findScope: memberScope,
      isRestricted: isRestrictedBySupportSession,
      ship: liveShipDeps,
    });
    if (answer.ok) revalidatePath(harnessHref(input.projectId), "layout");
    return answer;
  } catch (err) {
    logger.error({ err, project_id: input?.projectId }, "harness_ship_failed");
    return { ok: false, message: "Nothing was shipped. Try again." };
  }
}

/** Takes the live playbook back, as `withdraw_harness_playbook`. */
export async function withdrawHarnessPlaybookAction(
  input: ShipCandidateInput,
): Promise<ShipCandidateAnswer> {
  try {
    const answer = await withdrawPlaybookAsMember(input, {
      findScope: memberScope,
      isRestricted: isRestrictedBySupportSession,
      ship: liveShipDeps,
    });
    if (answer.ok) revalidatePath(harnessHref(input.projectId), "layout");
    return answer;
  } catch (err) {
    logger.error({ err, project_id: input?.projectId }, "harness_withdraw_failed");
    return { ok: false, message: "The playbook is still live. Try again." };
  }
}

/** Keeps that a person put a copied text live, as `mark_harness_live`. */
export async function markHarnessLiveAction(
  input: ShipCandidateInput,
): Promise<ShipCandidateAnswer> {
  try {
    const answer = await markLiveAsMember(input, {
      findScope: memberScope,
      isRestricted: isRestrictedBySupportSession,
      ship: liveShipDeps,
    });
    if (answer.ok) revalidatePath(harnessHref(input.projectId), "layout");
    return answer;
  } catch (err) {
    logger.error({ err, project_id: input?.projectId }, "harness_mark_live_failed");
    return { ok: false, message: "Ratel did not keep it. Try again." };
  }
}

/** Puts the version before back, as `take_back_harness_text`. */
export async function takeBackHarnessTextAction(
  input: ShipCandidateInput,
): Promise<ShipCandidateAnswer> {
  try {
    const answer = await takeBackAsMember(input, {
      findScope: memberScope,
      isRestricted: isRestrictedBySupportSession,
      ship: liveShipDeps,
    });
    if (answer.ok) revalidatePath(harnessHref(input.projectId), "layout");
    return answer;
  } catch (err) {
    logger.error({ err, project_id: input?.projectId }, "harness_take_back_failed");
    return { ok: false, message: "Nothing was changed. Try again." };
  }
}

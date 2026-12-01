import type { CardResult } from "@/lib/agents/cards/actions";
import { DEFER_PRESETS, type DeferPreset } from "@/lib/agents/cards/defer";
import type { MemberAction } from "@/lib/agents/cards/domain";
import type { Card } from "@/lib/agents/cards/types";
import type { ApproverLookup } from "@/lib/agents/cards/wiring";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import type { SlackActor } from "@/lib/views/slack/link";
import type { Verified } from "@/lib/views/slack/signature";
import {
  CARD_ACTION_IDS,
  type CardMessage,
  type CardRef,
  CONNECT_ACTION_ID,
  connectPrompt,
  escapeMrkdwn,
  FEEDBACK_ACTION_ID,
  FEEDBACK_BLOCK_ID,
  parseCardRef,
  REJECT_CALLBACK_ID,
  rejectModal,
} from "./message";

/**
 * A button press or a modal submission from Slack (spec 9.3). Nothing in the request is trusted
 * before its signature matches. The press maps to the card actions of the console with the surface
 * `slack`: the Ratel user linked to the Slack user is the approver, and an accepted card runs as
 * the Project Agent. An unlinked Slack user gets a prompt to connect, and nothing runs. Slack waits
 * three seconds for an answer, so the action runs after the answer (`later`) and its result comes
 * back to the person alone (`respond`).
 */

export interface InteractionDeps {
  verify(body: string, headers: Headers): Promise<Verified>;
  /** The card's project, for its organization. */
  project(projectId: string): Promise<{ id: string; organizationId: string } | null>;
  /** The `agents` flag. */
  enabled: AgentAccessDeps["enabled"];
  actor(who: { organizationId: string; teamId: string; slackUserId: string }): Promise<SlackActor>;
  getCard(projectId: string, cardId: string): Promise<Card | null>;
  /**
   * The linked user's current role in the organization, or null when they are not a member any
   * more: the link made at connect time is not trusted alone.
   */
  memberRole(organizationId: string, userId: string): Promise<string | null>;
  /** Whether the project or its organization is on hold: the console is closed then too. */
  onHold(project: { id: string; organizationId: string }): Promise<boolean>;
  /** `actOnAgentCard` with the card actions on the surface `slack`, for this access. */
  act(
    input: Record<string, unknown>,
    access: AgentAccessDeps,
    approver: ApproverLookup,
  ): Promise<CardResult>;
  openModal(
    target: { organizationId: string; teamId: string },
    triggerId: string,
    view: Record<string, unknown>,
  ): Promise<SlackOutcome>;
  /** A message that only the person who pressed sees, through the press's `response_url`. */
  respond(
    responseUrl: string,
    message: CardMessage & { response_type: "ephemeral" },
  ): Promise<SlackOutcome>;
  /** Runs work after the answer to Slack: next/server's `after` in the route. */
  later(work: () => Promise<void>): void;
  log(fields: Record<string, unknown>, event: string): void;
}

/** `code`: Slack's own error code, or the app's (`http_404`, `timeout`). Never the words sent. */
export type SlackOutcome = { ok: true } | { ok: false; code: string };

export type InteractionAnswer = { status: number; body?: Record<string, unknown> };

type Press = {
  kind: "button" | "submission";
  action: MemberAction | "reject_form";
  ref: CardRef;
  teamId: string;
  slackUserId: string;
  responseUrl: string | null;
  triggerId: string | null;
  feedback?: string;
  defer?: DeferPreset;
};

/** Why a signed press ran nothing: the names of its kind only, never its words or its people. */
type Dropped = { reason: string; payload_type?: string };

const OK: InteractionAnswer = { status: 200 };
const NOT_A_MEMBER =
  "Your Slack account is linked to a Ratel user who is not a member of this organization any more. Nothing was done.";
const ON_HOLD = "This workspace is not open yet. Nothing was done.";
const REFUSED: InteractionAnswer = { status: 401 };
const FORBIDDEN: InteractionAnswer = { status: 403 };
const DROPPED = "agent_slack_interaction_dropped";
/** A payload type, as Slack writes them. */
const SLACK_NAME = /^[a-z_.]{1,40}$/;

const PER_USER_WORDS: Partial<Record<MemberAction, string>> = {
  skip: "Skipped for you. The card stays for the others.",
  defer: "Deferred for you. It comes back in your Needs you list at that time.",
  ack: "Acked for you.",
};

export async function handleSlackInteraction(
  body: string,
  headers: Headers,
  deps: InteractionDeps,
): Promise<InteractionAnswer> {
  const verified = await deps.verify(body, headers);
  if (!verified.ok) return REFUSED;
  const press = pressOf(body, verified.teamId);
  // A link button's press: the link is the action.
  if (press === null) return OK;
  if ("reason" in press) {
    deps.log(press, DROPPED);
    return OK;
  }

  const project = await deps.project(press.ref.projectId);
  // A card of an organization that this workspace's signature did not prove is nobody's here.
  if (!project || !verified.organizationIds.includes(project.organizationId)) return FORBIDDEN;
  const organizationId = project.organizationId;
  const projectSubject = { projectId: project.id, organizationId, actor: `project:${project.id}` };
  if (!(await deps.enabled(projectSubject))) return FORBIDDEN;

  const who = await deps.actor({
    organizationId,
    teamId: press.teamId,
    slackUserId: press.slackUserId,
  });
  if (!who.linked) {
    await reply(press, { ...connectPrompt(who.prompt) }, deps);
    return OK;
  }
  // The checks of a console action, at each press: current membership, then the hold.
  const role = await deps.memberRole(organizationId, who.userId);
  if (!role) {
    await reply(press, text(NOT_A_MEMBER), deps);
    return OK;
  }
  if (await deps.onHold(project)) {
    await reply(press, text(ON_HOLD), deps);
    return OK;
  }
  const approver: ApproverLookup = async () => ({ kind: "member", role });

  // The trigger lasts three seconds: the modal opens before the answer.
  if (press.action === "reject" && press.kind === "button") {
    const card = await deps.getCard(project.id, press.ref.cardId);
    // A private card is its member's alone, as `actOnAgentCard` sees it.
    const seen = card && (card.privateTo === null || card.privateTo === who.userId);
    if (!seen || !press.triggerId) {
      deps.log({ reason: seen ? "no_trigger" : "no_card", payload_type: "block_actions" }, DROPPED);
      return OK;
    }
    const opened = await deps.openModal(
      { organizationId, teamId: press.teamId },
      press.triggerId,
      rejectModal(card, press.responseUrl),
    );
    if (!opened.ok) {
      deps.log({ code: opened.code }, "agent_card_slack_modal_failed");
      await reply(press, text("Slack could not open the feedback form. Try again."), deps);
    }
    return OK;
  }

  const access: AgentAccessDeps = {
    getSession: async () => ({
      user: { id: who.userId, externalId: who.userId, name: who.userName },
    }),
    findProjectScope: async (projectId) =>
      projectId === project.id
        ? { project: { id: project.id }, organization: { id: organizationId } }
        : null,
    enabled: deps.enabled,
    isRestricted: async () => false,
  };
  const action = press.action === "reject_form" ? "reject" : press.action;
  deps.later(async () => {
    try {
      const result = await deps.act(
        {
          projectId: project.id,
          cardId: press.ref.cardId,
          action,
          ...(press.feedback ? { feedback: press.feedback } : {}),
          ...(press.defer ? { defer: { preset: press.defer, timeZone: "UTC" } } : {}),
        },
        access,
        approver,
      );
      if (!result.ok) await reply(press, text(result.error), deps);
      else if (
        PER_USER_WORDS[action] &&
        !(action === "ack" && result.card.status === "acknowledged")
      )
        await reply(press, text(PER_USER_WORDS[action] ?? ""), deps);
    } catch (error) {
      deps.log(
        {
          project_id: project.id,
          card_id: press.ref.cardId,
          error: error instanceof Error ? error.name : "unknown",
        },
        "agent_card_slack_action_failed",
      );
      await reply(press, text("The action failed. Try again from Ratel."), deps);
    }
  });
  return OK;
}

/** Slack answers a press only to `https://hooks.slack.com/…` (or GovSlack's): never anywhere else. */
export function isSlackResponseUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === "https:" &&
      (url.hostname === "hooks.slack.com" || url.hostname === "hooks.slack-gov.com")
    );
  } catch {
    return false;
  }
}

/** The press, why it runs nothing, or null for a link button's press. */
function pressOf(body: string, teamId: string): Press | Dropped | null {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(new URLSearchParams(body).get("payload") ?? "") as Record<string, unknown>;
  } catch {
    return { reason: "bad_payload" };
  }
  if (typeof payload !== "object" || payload === null) return { reason: "bad_payload" };
  const kind =
    typeof payload.type === "string"
      ? { payload_type: SLACK_NAME.test(payload.type) ? payload.type : "other" }
      : {};
  const dropped = (reason: string): Dropped => ({ reason, ...kind });
  const user = (payload.user ?? {}) as { id?: unknown };
  if (typeof user.id !== "string" || !user.id) return dropped("no_user");
  const base = {
    teamId,
    slackUserId: user.id,
    responseUrl: typeof payload.response_url === "string" ? payload.response_url : null,
    triggerId: typeof payload.trigger_id === "string" ? payload.trigger_id : null,
  };

  if (payload.type === "block_actions") {
    const [first] = Array.isArray(payload.actions)
      ? (payload.actions as Record<string, unknown>[])
      : [];
    if (!first) return dropped("no_action");
    if (first.action_id === CONNECT_ACTION_ID || first.action_id === CARD_ACTION_IDS.open)
      return null;
    const action = actionOf(first.action_id);
    if (!action) return dropped("unknown_action");
    const option = (first.selected_option ?? {}) as { value?: unknown };
    const raw = action === "defer" ? option.value : first.value;
    const ref = parseCardRef(raw);
    if (!ref) return dropped("bad_card_ref");
    const defer = action === "defer" ? deferOf(raw) : undefined;
    if (action === "defer" && !defer) return dropped("bad_defer");
    return { kind: "button", action, ref, ...base, ...(defer ? { defer } : {}) };
  }

  if (payload.type === "view_submission") {
    const view = (payload.view ?? {}) as {
      callback_id?: unknown;
      private_metadata?: unknown;
      state?: { values?: Record<string, Record<string, { value?: unknown }>> };
    };
    if (view.callback_id !== REJECT_CALLBACK_ID) return dropped("unknown_view");
    const ref = parseCardRef(view.private_metadata);
    if (!ref) return dropped("bad_card_ref");
    const value = view.state?.values?.[FEEDBACK_BLOCK_ID]?.[FEEDBACK_ACTION_ID]?.value;
    return {
      kind: "submission",
      action: "reject_form",
      ref,
      ...base,
      responseUrl: responseUrlOf(view.private_metadata),
      ...(typeof value === "string" && value.trim() ? { feedback: value.trim() } : {}),
    };
  }
  return dropped("unknown_type");
}

function responseUrlOf(metadata: unknown): string | null {
  try {
    const { r } = JSON.parse(String(metadata)) as { r?: unknown };
    return typeof r === "string" ? r : null;
  } catch {
    return null;
  }
}

function actionOf(raw: unknown): MemberAction | null {
  for (const [action, id] of Object.entries(CARD_ACTION_IDS))
    if (id === raw && action !== "open") return action as MemberAction;
  return null;
}

function deferOf(raw: unknown): DeferPreset | undefined {
  try {
    const { d } = JSON.parse(String(raw)) as { d?: unknown };
    return DEFER_PRESETS.find((preset) => preset === d && preset !== "custom");
  } catch {
    return undefined;
  }
}

/** One answer to the person who pressed. One that does not arrive is logged with its code only. */
async function reply(press: Press, message: CardMessage, deps: InteractionDeps): Promise<void> {
  const answered = await answer(press.responseUrl, message, deps);
  if (!answered.ok) deps.log({ code: answered.code }, "agent_card_slack_reply_failed");
}

async function answer(
  responseUrl: string | null,
  message: CardMessage,
  deps: InteractionDeps,
): Promise<SlackOutcome> {
  if (!responseUrl) return { ok: false, code: "no_response_url" };
  if (!isSlackResponseUrl(responseUrl)) return { ok: false, code: "bad_response_url" };
  return deps.respond(responseUrl, { ...message, response_type: "ephemeral" });
}

/** Words of an answer may name people: they are data, as on a card. */
function text(words: string): CardMessage {
  return {
    text: words,
    blocks: [{ type: "section", text: { type: "mrkdwn", text: escapeMrkdwn(words) } }],
  };
}

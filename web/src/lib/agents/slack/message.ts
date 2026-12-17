import { DEFER_PRESETS, type DeferPreset } from "@/lib/agents/cards/defer";
import { type CardSurface, type MemberAction, memberActions } from "@/lib/agents/cards/domain";
import { cardPrompt } from "@/lib/agents/cards/prompt";
import type { Card } from "@/lib/agents/cards/types";
import { agentHref } from "@/lib/agents/paths";
import { isFixHandoff, isFixPublish, publishedOf } from "@/lib/views/fix-requests/handoff";

/**
 * A card as one Slack message (spec 9.3): its words, its state and the buttons its kind and state
 * allow. The card's words are data: Slack's markup in them is escaped, so a card never mentions
 * anyone or links anywhere it did not mean to. An open card also has the one-line prompt for
 * Claude Code (`cards/prompt.ts`) as a code block above its buttons; a card that is not open any
 * more drops it, as it drops the buttons of a live card.
 */

export type BlockKit = { type: string } & Record<string, unknown>;
export type CardMessage = { text: string; blocks: BlockKit[] };

/** Which card a button or a modal is about. */
export type CardRef = { projectId: string; cardId: string };

export const CARD_ACTION_IDS = {
  accept: "card.accept",
  reject: "card.reject",
  ack: "card.ack",
  skip: "card.skip",
  defer: "card.defer",
  open: "card.open",
} as const;

/** The connect prompt's button: a link, so its press runs nothing. */
export const CONNECT_ACTION_ID = "connect.open";

export const REJECT_CALLBACK_ID = "card.reject_feedback";
export const FEEDBACK_BLOCK_ID = "feedback";
export const FEEDBACK_ACTION_ID = "feedback_text";

/** What Slack shows of a section: it refuses more than 3000 characters. */
const MAX_SECTION = 2_900;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The line above an open card's prompt. */
const PROMPT_LEAD = "Copy this into Claude Code:";

const SURFACE_WORDS: Record<CardSurface, string> = {
  ui: "in the console",
  slack: "in Slack",
  mcp: "through MCP",
};

const DEFER_WORDS: Record<Exclude<DeferPreset, "custom">, string> = {
  "1h": "For 1 hour",
  tomorrow_9: "Until tomorrow 09:00 UTC",
  next_monday_9: "Until Monday 09:00 UTC",
};

const BUTTON_WORDS: Record<Exclude<MemberAction, "defer">, string> = {
  accept: "Accept",
  reject: "Reject",
  ack: "Ack",
  skip: "Skip",
};

/** The message of a card in its state now. `origin` is this deployment's, for Open in Ratel. */
export function cardMessage(card: Card, origin: string): CardMessage {
  const blocks: BlockKit[] = [
    section(`*${escapeMrkdwn(card.title)}*\n${escapeMrkdwn(card.summary)}`),
    context(
      `${card.kind === "proposal" ? "Proposal" : "Notification"} · Severity ${card.severity}`,
    ),
  ];
  if (card.why) blocks.push(section(`*Why it matters:* ${escapeMrkdwn(card.why)}`));
  if (card.evidence.length > 0)
    blocks.push(
      section(
        card.evidence
          .map(
            (item) =>
              `• ${escapeMrkdwn(item.label)}${item.value ? `: ${escapeMrkdwn(item.value)}` : ""}`,
          )
          .join("\n"),
      ),
    );
  if (card.action) blocks.push(context(`Action: \`${escapeMrkdwn(card.action.operationId)}\``));
  const state = stateLine(card);
  if (state) blocks.push(section(state));
  if (card.status === "open") {
    blocks.push(context(PROMPT_LEAD), codeBlock(cardPrompt(card)));
  }
  blocks.push({ type: "actions", block_id: "card_actions", elements: buttons(card, origin) });
  return { text: plain(card.title), blocks };
}

/** Reject asks for the reason in a modal; the feedback is optional, as on the console. */
export function rejectModal(
  card: Card,
  /** Where the result goes to the person alone: a submission carries none of its own. */
  responseUrl?: string | null,
): BlockKit & { callback_id: string; private_metadata: string } {
  return {
    type: "modal",
    callback_id: REJECT_CALLBACK_ID,
    private_metadata: JSON.stringify({
      p: card.projectId,
      c: card.id,
      ...(responseUrl ? { r: responseUrl } : {}),
    }),
    title: { type: "plain_text", text: "Reject the card" },
    submit: { type: "plain_text", text: "Reject" },
    close: { type: "plain_text", text: "Cancel" },
    blocks: [
      section(`*${escapeMrkdwn(card.title)}*`),
      {
        type: "input",
        block_id: FEEDBACK_BLOCK_ID,
        optional: true,
        label: { type: "plain_text", text: "Feedback for the agent" },
        hint: {
          type: "plain_text",
          text: "Why not? The agent keeps it in its memory and does not propose this again.",
        },
        element: {
          type: "plain_text_input",
          action_id: FEEDBACK_ACTION_ID,
          multiline: true,
          max_length: 2_000,
        },
      },
    ],
  };
}

/** What an unlinked Slack user sees, only them. */
export function connectPrompt(prompt: { text: string; url: string }): CardMessage {
  return {
    text: prompt.text,
    blocks: [
      section(escapeMrkdwn(prompt.text)),
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: CONNECT_ACTION_ID,
            text: { type: "plain_text", text: "Connect your account" },
            url: prompt.url,
            style: "primary",
          },
        ],
      },
    ],
  };
}

/** The card a button's value or a modal's metadata names; null for anything else. */
export function parseCardRef(raw: unknown): CardRef | null {
  if (typeof raw !== "string" || raw.length > 3_000) return null;
  try {
    const { p, c } = JSON.parse(raw) as { p?: unknown; c?: unknown };
    return typeof p === "string" && UUID.test(p) && typeof c === "string" && UUID.test(c)
      ? { projectId: p, cardId: c }
      : null;
  } catch {
    return null;
  }
}

/** Slack's mrkdwn markup in text that is data: `&`, `<` and `>`. */
export function escapeMrkdwn(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function buttons(card: Card, origin: string): BlockKit[] {
  const value = refValue(card);
  // A fix's hand-off copies the fix's prompt in Ratel: Slack has no Accept for it.
  const allowed = memberActions(card).filter(
    (action) => action !== "accept" || !isFixHandoff(card.action),
  );
  // On a shared message, a card that is resolved keeps only Ack: skip and defer are for a live one.
  const shown = card.status === "open" ? allowed : allowed.filter((action) => action === "ack");
  const elements: BlockKit[] = [];
  for (const action of shown) {
    if (action === "defer") {
      elements.push({
        type: "static_select",
        action_id: CARD_ACTION_IDS.defer,
        placeholder: { type: "plain_text", text: "Defer" },
        options: DEFER_PRESETS.filter((preset) => preset !== "custom").map((preset) => ({
          text: { type: "plain_text", text: DEFER_WORDS[preset as keyof typeof DEFER_WORDS] },
          value: JSON.stringify({ ...JSON.parse(value), d: preset }),
        })),
      });
      continue;
    }
    elements.push({
      type: "button",
      action_id: CARD_ACTION_IDS[action],
      text: {
        type: "plain_text",
        text:
          action === "accept" && isFixPublish(card.action)
            ? "Approve & publish"
            : BUTTON_WORDS[action],
      },
      value,
      ...(action === "accept" ? { style: "primary" } : {}),
      ...(action === "reject" ? { style: "danger" } : {}),
    });
  }
  elements.push({
    type: "button",
    action_id: CARD_ACTION_IDS.open,
    text: { type: "plain_text", text: "Open in Ratel" },
    url: `${origin}${agentHref(card.projectId, card.threadId)}`,
  });
  return elements;
}

/** Who resolved it, how, where and when; null while it is open. */
function stateLine(card: Card): string | null {
  const who = escapeMrkdwn(card.resolvedByName ?? card.resolvedBy ?? "someone");
  const where = card.resolvedVia ? ` ${SURFACE_WORDS[card.resolvedVia]}` : "";
  const when = card.resolvedAt ? ` ${slackDate(card.resolvedAt)}` : "";
  // A fix's hand-off: the member copied its prompt for their coding agent. Ratel runs nothing.
  if (isFixHandoff(card.action) && card.outcome === "accepted") {
    if (card.status === "applying" || card.status === "resolved") {
      return `:outbox_tray: Handed off by ${who}${where}${when} to their coding agent.`;
    }
    if (card.status === "failed") {
      return `:warning: ${who} tried to hand off the fix${where}${when}, but it failed: ${escapeMrkdwn(card.failure ?? "no reason")}`;
    }
  }
  // Approve & publish of a tested prompt edit: the version it made live, or that nothing went live.
  if (isFixPublish(card.action) && card.outcome === "accepted") {
    const published = publishedOf(card.result);
    if (card.status === "resolved" && published) {
      return `:rocket: Approved & published by ${who}${where}${when} as ${escapeMrkdwn(published.promptName)} v${published.version}.`;
    }
    if (card.status === "applying") {
      return `:hourglass_flowing_sand: Approved by ${who}${where}${when}: publishing now.`;
    }
    if (card.status === "failed") {
      return `:warning: ${who} tried to approve & publish${where}${when}, but it failed: ${escapeMrkdwn((card.failure ?? "no reason").replace(/\.$/, ""))}. Nothing was published.`;
    }
  }
  switch (card.status) {
    case "open":
      return null;
    case "applying":
      return `:hourglass_flowing_sand: Accepted by ${who}${where}${when}: running now.`;
    case "resolved":
      if (card.outcome === "rejected") {
        const feedback = card.feedback ? `: “${escapeMrkdwn(card.feedback)}”` : ".";
        return `:x: Rejected by ${who}${where}${when}${feedback}`;
      }
      return `:white_check_mark: Accepted by ${who}${where}${when}. It ran as the Project Agent.`;
    case "failed":
      return `:warning: Accepted by ${who}${where}${when}, but it failed: ${escapeMrkdwn(card.failure ?? "no reason")}`;
    case "acknowledged":
      return `:eyes: Acked by ${who}${where}${when}.`;
    case "superseded":
      return "A newer card replaced this one.";
    case "expired":
      return "This card is not true any more.";
  }
}

/** A date that each reader sees in their own time zone. */
function slackDate(at: Date): string {
  const seconds = Math.floor(at.getTime() / 1000);
  return `<!date^${seconds}^{date_short_pretty} at {time}|${at.toISOString()}>`;
}

function refValue(card: Pick<Card, "projectId" | "id">): string {
  return JSON.stringify({ p: card.projectId, c: card.id });
}

function section(text: string): BlockKit {
  return { type: "section", text: { type: "mrkdwn", text: text.slice(0, MAX_SECTION) } };
}

function context(text: string): BlockKit {
  return { type: "context", elements: [{ type: "mrkdwn", text: text.slice(0, MAX_SECTION) }] };
}

/**
 * A code block that Slack shows as written: a `rich_text` block reads no markup in its text, so
 * the text needs no escape and cannot end the block early, as three backticks in mrkdwn could.
 */
function codeBlock(text: string): BlockKit {
  return {
    type: "rich_text",
    elements: [
      {
        type: "rich_text_preformatted",
        elements: [{ type: "text", text: text.slice(0, MAX_SECTION) }],
      },
    ],
  };
}

/** The notification's text: no markup is read in it, but `<` and `&` are still escaped. */
function plain(text: string): string {
  return escapeMrkdwn(text).slice(0, MAX_SECTION);
}

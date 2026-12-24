import { agentHref } from "@/lib/agents/paths";
import { escapeMrkdwn } from "@/lib/agents/slack/message";
import { incidentHref } from "@/lib/views/alerts/links";
import type { IncidentInvestigation } from "@/lib/views/incidents/types";

/**
 * The reply of an investigation in the Slack thread of its alert message: the agent's finding (or
 * the triage's reason for no action), the cards the run opened with their links, and the link to
 * the incident. The agent's words are data: escaped, so they never mention or link.
 */

/** A finding longer than this is cut: the incident has all of it. */
export const MAX_SUMMARY_CHARS = 2_500;

const KIND_LABEL = { proposal: "Proposal", notification: "Notification" } as const;

export function investigationReply(
  reply: { projectId: string; incidentId: string; investigation: IncidentInvestigation },
  origin: string,
): { text: string } {
  const { projectId, incidentId, investigation } = reply;
  const triaged = investigation.status === "skipped";
  const heading = triaged
    ? ":information_source: *Ratel's agent saw no need to investigate*"
    : ":mag: *Ratel's agent looked into this alert*";
  const thread = investigation.threadId ? agentHref(projectId, investigation.threadId) : null;
  const cards = investigation.cards.map(({ kind, title }) =>
    thread
      ? `${KIND_LABEL[kind]}: <${origin}${thread}|${escapeMrkdwn(oneLine(title))}>`
      : `${KIND_LABEL[kind]}: ${escapeMrkdwn(oneLine(title))}`,
  );
  return {
    text: [
      heading,
      escapeMrkdwn(slackBold(cut(investigation.summary ?? ""))),
      ...cards,
      `<${origin}${incidentHref(projectId, incidentId)}|Open the incident>`,
    ].join("\n"),
  };
}

/** Markdown's bold is Slack's single star. */
function slackBold(text: string): string {
  return text.replace(/\*\*([^*\n]+)\*\*/g, "*$1*");
}

function cut(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_SUMMARY_CHARS
    ? `${trimmed.slice(0, MAX_SUMMARY_CHARS).trimEnd()}…`
    : trimmed;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

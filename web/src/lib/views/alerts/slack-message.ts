import { asOneLine } from "@/lib/contracts/json-text";
import { conditionText, measuredText, unitOf } from "@/lib/views/alerts/format";
import { alertHref, alertTracesHref, incidentHref } from "@/lib/views/alerts/links";
import type { AlertNotice } from "@/lib/views/alerts/notifier";

/**
 * Where a message leads: the incident (null: the fire opened none, as before incidents existed),
 * the matching traces (`alertTracesHref`; null for a malformed query) and the alert.
 */
export interface SlackMessageLinks {
  alert: string;
  traces: string | null;
  incident: string | null;
}

/** The message of a notice, with its links on this deployment's origin (`baseUrl`). */
export function slackNoticeMessage(notice: AlertNotice, baseUrl: string): { text: string } {
  const traces = alertTracesHref(notice.projectId, notice);
  return slackMessage(notice, {
    alert: `${baseUrl}${alertHref(notice.projectId, notice.ruleId)}`,
    traces: traces && `${baseUrl}${traces}`,
    incident: notice.incidentId && `${baseUrl}${incidentHref(notice.projectId, notice.incidentId)}`,
  });
}

/** The body of one Slack post: short, with the numbers, the way to the traces and to the alert. */
export function slackMessage(notice: AlertNotice, links: SlackMessageLinks): { text: string } {
  const unit = unitOf(notice.query);
  const title = notice.kind === "fire" ? ":rotating_light: Alert" : ":white_check_mark: Recovered";
  const value = notice.value === null ? "no data" : measuredText(notice.value, unit);
  return {
    text: [
      `${title}: *${escaped(notice.ruleName)}* (${escaped(notice.projectName)})`,
      escaped(`Value ${value}. Alert when ${conditionText(notice, notice)}.`),
      linksLine(notice, links),
    ].join("\n"),
  };
}

/** What another part of Ratel tells the people of a project (`notices.ts`). */
export function slackProjectMessage(
  { title, text, path, projectName }: Record<"title" | "text" | "path" | "projectName", string>,
  baseUrl: string,
): { text: string } {
  return {
    text: [
      `*${escaped(title)}* (${escaped(projectName)})`,
      escaped(text),
      `<${baseUrl}${path}|Open it in Ratel>`,
    ].join("\n"),
  };
}

export function slackTestMessage(destinationName: string, projectName: string): { text: string } {
  return {
    text: `Test message from Ratel: *${escaped(destinationName)}* (${escaped(projectName)}) receives alerts here.`,
  };
}

/**
 * The incident first: its page says at once what happens. Then the traces: a fire's fail the
 * rule's check, a recovery's are every trace of its window.
 */
function linksLine({ kind }: AlertNotice, { alert, traces, incident }: SlackMessageLinks): string {
  const tracesLabel = kind === "fire" ? "See the matching traces" : "See the traces";
  return [
    incident ? `<${incident}|Open the incident>` : null,
    traces ? `<${traces}|${tracesLabel}>` : null,
    `<${alert}|Open the alert>`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Slack has no escape for its formatting marks: each one is shown as a character that looks like it. */
const FORMATTING_MARKS: Readonly<Record<string, string>> = {
  "*": "\u2217",
  _: "\u02CD",
  "~": "\u223C",
  "`": "\u02CB",
};

/**
 * A name or a sentence as plain text on one line: Slack's three control characters, so it is never
 * a link or a mention; its formatting marks, so it is never bold, italic, struck or code; and no
 * line break, so it never starts a line of its own.
 */
function escaped(text: string): string {
  return asOneLine(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[*_~`]/g, (mark) => FORMATTING_MARKS[mark]);
}

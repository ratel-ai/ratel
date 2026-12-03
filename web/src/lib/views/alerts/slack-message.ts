import { asOneLine } from "@/lib/contracts/json-text";
import { conditionText, measuredText, unitOf } from "@/lib/views/alerts/format";
import type { AlertNotice } from "@/lib/views/alerts/notifier";

/** The body of one Slack post: short, with the numbers and the way to the alert. */
export function slackMessage(notice: AlertNotice, alertUrl: string): { text: string } {
  const unit = unitOf(notice.query);
  const title = notice.kind === "fire" ? ":rotating_light: Alert" : ":white_check_mark: Recovered";
  const value = notice.value === null ? "no data" : measuredText(notice.value, unit);
  return {
    text: [
      `${title}: *${escaped(notice.ruleName)}* (${escaped(notice.projectName)})`,
      escaped(`Value ${value}. Alert when ${conditionText(notice, notice)}.`),
      `<${alertUrl}|Open the alert>`,
    ].join("\n"),
  };
}

export function slackTestMessage(destinationName: string, projectName: string): { text: string } {
  return {
    text: `Test message from Ratel: *${escaped(destinationName)}* (${escaped(projectName)}) receives alerts here.`,
  };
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

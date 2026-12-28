import { formatCount } from "@/lib/readings/trace-signals/claims";
import type { HallucinationGroup } from "@/lib/readings/trace-signals/hallucinations/kinds";
import type { ReplyShare } from "@/lib/views/health/hallucinations/page-model";
import type { ToolNameCheck } from "@/lib/views/health/hallucinations/tool-names";

/**
 * What a window without findings says (pure). `clean`: at least one group was
 * checked and nothing was found, which is good news and reads as such, with
 * one line on what was checked; the agent is called trustworthy only when all
 * of it was checked: every group, every kind, and replies in most turns. `unchecked`: no group had anything to read,
 * so nothing is claimed.
 */
export interface CleanResult {
  state: "clean" | "unchecked";
  title: string;
  info: string;
}

export const TRUSTWORTHY = "Your agent is trustworthy";
export const NONE_FOUND = "No hallucinations found";

/** Replies in fewer turns than this leave the agent's answers unread. */
const REPLIES_READ = 0.5;
/** Groups that are read from the reply. */
const FROM_REPLIES: ReadonlySet<HallucinationGroup> = new Set(["answer", "completion"]);

const CHECKED_AS: Record<HallucinationGroup, string> = {
  tool: "tools",
  input: "inputs",
  answer: "answers",
  completion: "completion claims",
};

const listed = (words: readonly string[]): string =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;

export function cleanResult({
  groups,
  uncheckedKinds,
  replyShare,
  toolNames,
  turns,
  span,
}: {
  groups: ReadonlyArray<{ group: HallucinationGroup; unchecked: string | null }>;
  /** Kinds of a checked group that could not be checked. */
  uncheckedKinds: readonly unknown[];
  /** How many turns carried a reply; null when that is not known. */
  replyShare: ReplyShare | null;
  /** The tool check by name, when that is how tools were checked. */
  toolNames: ToolNameCheck | null;
  turns: number;
  span: string;
}): CleanResult {
  const repliesRead =
    replyShare !== null && replyShare.withReply >= replyShare.turns * REPLIES_READ;
  const checked = groups.filter(
    ({ group, unchecked }) =>
      unchecked === null && (replyShare === null || repliesRead || !FROM_REPLIES.has(group)),
  );
  if (checked.length === 0)
    return {
      state: "unchecked",
      title: "Nothing to check yet",
      info: "Your agent's traces carry no finished tool calls, error text or replies.",
    };
  const everything =
    checked.length === groups.length &&
    uncheckedKinds.length === 0 &&
    repliesRead &&
    toolNames === null;
  const unread =
    replyShare !== null && !repliesRead
      ? ` ${replyShare.withReply === 0 ? "None" : `Only ${formatCount(replyShare.withReply)}`} of the last ${formatCount(replyShare.turns)} turns with a tool call carried the agent's reply, so its answers were not checked.`
      : "";
  return {
    state: "clean",
    title: everything ? TRUSTWORTHY : NONE_FOUND,
    info: `Checked the ${listed(checked.map(({ group }) => CHECKED_AS[group]))} of ${formatCount(turns)} ${turns === 1 ? "turn" : "turns"} ${span}.${unread}`,
  };
}

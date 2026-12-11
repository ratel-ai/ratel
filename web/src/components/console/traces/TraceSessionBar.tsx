import { cn } from "@ratel/design-system/cn";
import { LinkPending } from "@ratel/design-system/link-pending";
import { SELECTION_SCOPE } from "@ratel/design-system/link-selection";
import { MessagesSquare } from "lucide-react";
import Link from "next/link";
import { turnWindow } from "@/lib/synthesis/traces/v2/turn-window";
import type { TraceSession } from "@/lib/views/session-chat/trace-session";

/**
 * On a turn's trace page (RC-472): the session it is
 * part of, as a link to the session's chat, and the session's turns on top,
 * each opening its own trace. A turn with no trace shows dashed and opens the
 * session's Trace view at that turn instead.
 */
export function TraceSessionBar({
  projectId,
  session,
}: {
  projectId: string;
  session: TraceSession;
}) {
  const project = `/project/${encodeURIComponent(projectId)}`;
  const sessionHref = `${project}/sessions/${encodeURIComponent(session.sessionId)}`;
  const byIndex = new Map(session.turns.map((turn) => [turn.turnIndex, turn]));
  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2"
      data-trace-session={session.sessionId}
    >
      <Link
        href={sessionHref}
        className="flex min-w-0 items-center gap-1.5 text-ui text-fg-muted hover:text-fg"
        data-part-of-session
      >
        <MessagesSquare className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0">Part of session ·</span>
        <span className="truncate text-fg">{session.title}</span>
        <LinkPending reach="page" />
      </Link>
      {session.turns.length > 1 ? (
        <nav
          aria-label="Turns of this session"
          className={cn("flex flex-wrap items-center gap-1.5", SELECTION_SCOPE)}
          data-turn-picker
        >
          <span className="mr-1 text-ui text-fg-muted">Turn</span>
          {turnWindow(
            session.turns.map((turn) => turn.turnIndex),
            session.turnIndex,
          ).map((item, position) => {
            if (item === "gap") {
              // The hidden turns are all in the session's chat.
              return (
                <Link
                  key={`gap-${position}`}
                  href={sessionHref}
                  aria-label="All turns, in the session"
                  className="px-1 text-ui text-fg-subtle hover:text-fg"
                  data-turn-gap
                >
                  …
                  <LinkPending reach="page" />
                </Link>
              );
            }
            const turn = byIndex.get(item);
            if (!turn) return null;
            return (
              <Link
                key={turn.turnIndex}
                href={
                  turn.traceId
                    ? `${project}/traces/${encodeURIComponent(turn.traceId)}`
                    : `${sessionHref}?view=trace&turn=${turn.turnIndex}`
                }
                aria-current={turn.turnIndex === session.turnIndex ? "page" : undefined}
                title={turn.ask ?? undefined}
                data-turn={turn.turnIndex}
                className={cn(
                  "min-w-8 rounded-md border px-2 py-0.5 text-center text-ui tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-focus",
                  turn.turnIndex === session.turnIndex
                    ? "border-line-active bg-raised font-medium text-fg"
                    : "border-line text-fg-muted hover:bg-hover",
                  turn.traceId === null && "border-dashed",
                  // The turn clicked takes the current look while it loads; the current one lets go.
                  "has-[[data-link-pending]]:border-line-active has-[[data-link-pending]]:bg-raised has-[[data-link-pending]]:text-fg",
                  turn.turnIndex === session.turnIndex &&
                    "group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:border-line group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:bg-transparent group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:text-fg-muted",
                )}
              >
                {turn.turnIndex}
                <LinkPending reach="page" />
              </Link>
            );
          })}
        </nav>
      ) : null}
    </div>
  );
}

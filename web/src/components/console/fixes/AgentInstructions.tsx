"use client";

import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useCallback, useState } from "react";
import { CopyChangeButton } from "./CopyChangeButton";

const LINK =
  "inline-flex items-center gap-1 rounded-sm text-fg-muted underline-offset-2 transition-colors duration-120 hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none";

/**
 * Proven fixes (`sessionIssues`), in the fix's top box: what the copy button puts on the clipboard,
 * shown before it is copied. The instructions scroll in a short frame whose lower edge blurs while
 * there is more to read, with the copy button, primary, on the frame's bar. Under it, that a coding
 * agent reads the runs itself once Ratel's MCP is connected, with the setup page.
 */
export function AgentInstructions({
  text,
  label,
  projectId,
}: {
  text: string;
  label: string;
  projectId?: string;
}) {
  const [more, setMore] = useState(true);
  // The blur shows while the box has more below; at the end the last lines read clear.
  const onScroll = useCallback((el: HTMLElement | null) => {
    if (el) setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 4);
  }, []);
  return (
    <section aria-label="Instructions for your coding agent" className="flex flex-col gap-2">
      <div
        className="overflow-hidden rounded-lg border border-line bg-rail"
        data-agent-instructions=""
      >
        <div className="flex h-10 items-center gap-2 border-b border-line pr-1.5 pl-3">
          <span className="min-w-0 truncate text-xs font-medium text-fg-subtle">
            Instructions for your coding agent
          </span>
          <span className="ml-auto shrink-0">
            <CopyChangeButton text={text} label={label} variant="primary" />
          </span>
        </div>
        <div className="relative">
          <pre
            ref={onScroll}
            onScroll={(event) => onScroll(event.currentTarget)}
            tabIndex={0}
            className="max-h-36 overflow-y-auto p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset"
          >
            <code translate="no">{text}</code>
          </pre>
          {more ? (
            <div
              aria-hidden
              data-agent-instructions-fade=""
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-rail to-transparent backdrop-blur-[1.5px] [mask-image:linear-gradient(to_top,black,transparent)]"
            />
          ) : null}
        </div>
      </div>
      <p className="text-xs text-fg-subtle">
        Paste them into Claude Code, Cursor or another coding agent in this agent's code. With
        Ratel's MCP connected, it reads the runs behind this fix itself.
        {projectId ? (
          <>
            {" "}
            <Link href={`/project/${projectId}/mcp-setup`} prefetch={false} className={LINK}>
              Connect MCP
              <ArrowUpRight aria-hidden className="size-3" />
            </Link>
          </>
        ) : null}
      </p>
    </section>
  );
}

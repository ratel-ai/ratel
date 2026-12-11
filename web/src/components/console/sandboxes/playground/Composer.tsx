"use client";

import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { Spinner } from "@ratel/design-system/spinner";
import { ArrowUp, Sparkles } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { ComposerKind } from "@/lib/views/sandboxes/playground-chat";

/**
 * The one input of the Playground: what the member types goes to every lane. Enter sends,
 * Shift+Enter breaks the line. A JSON input is edited as JSON; on an empty chat the example of
 * the version is one click away. A send returns whether it went out: the draft clears only then.
 * `tools` sits at the start of its foot: the lanes of the Playground, each one chip.
 */
export function Composer({
  kind,
  example,
  tools,
  empty,
  busy,
  disabled,
  error,
  onSend,
}: {
  kind: ComposerKind;
  /** The example of `ratel.yaml`, as the composer edits it. */
  example: string;
  /** The controls at the start of the foot. */
  tools?: ReactNode;
  empty: boolean;
  /** A turn is in flight: the next one waits for its answers. */
  busy: boolean;
  disabled: boolean;
  error: string | null;
  onSend: (text: string) => Promise<boolean>;
}) {
  const json = kind.kind === "json";
  const [draft, setDraft] = useState(json ? example : "");
  const [sending, setSending] = useState(false);
  const blocked = busy || disabled || sending;

  async function send(text: string) {
    if (!text.trim() || blocked) return;
    setSending(true);
    try {
      if ((await onSend(json ? text : text.trim())) && !json) setDraft("");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {empty && example && !json ? (
        <button
          type="button"
          disabled={blocked}
          onClick={() => void send(example)}
          className="flex items-center gap-2 self-start rounded-full border border-line bg-raised px-3 py-1 text-xs text-fg-muted outline-none hover:border-line-active hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
        >
          <Sparkles className="size-3.5 text-fg-subtle" aria-hidden />
          <span className="max-w-[60ch] truncate">{example}</span>
        </button>
      ) : null}
      <form
        className="flex flex-col gap-2 rounded-xl border border-line-strong bg-raised px-3 pt-3 pb-2 shadow-overlay transition-[border-color,box-shadow] duration-120 has-[textarea:focus]:border-line-active has-[textarea:focus]:ring-3 has-[textarea:focus]:ring-focus/15 motion-reduce:transition-none"
        onSubmit={(event) => {
          event.preventDefault();
          void send(draft);
        }}
      >
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              (!json || event.metaKey || event.ctrlKey)
            ) {
              event.preventDefault();
              void send(draft);
            }
          }}
          rows={json ? 6 : 2}
          spellCheck={!json}
          placeholder={
            kind.kind === "field"
              ? `Message — sent as \`${kind.field}\``
              : empty
                ? "Send a message to start the chat"
                : "Reply…"
          }
          aria-label="Message"
          className={cn(
            "max-h-72 min-h-12 w-full resize-none bg-transparent text-ui text-fg outline-none focus-visible:outline-none placeholder:text-fg-subtle",
            json && "font-mono text-xs",
          )}
        />
        <div className="flex items-end gap-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{tools}</div>
          <p className="hidden shrink-0 items-center gap-3 pb-1 text-xs text-fg-subtle sm:flex">
            {busy ? (
              <span>Waiting for the answers…</span>
            ) : (
              <>
                <span>
                  <Kbd>{json ? "⌘↵" : "↵"}</Kbd> send
                </span>
                {json ? null : (
                  <span>
                    <Kbd>⇧↵</Kbd> new line
                  </span>
                )}
              </>
            )}
          </p>
          <IconButton
            type="submit"
            label="Send"
            variant="primary"
            size="icon-sm"
            className="rounded-full"
            disabled={!draft.trim() || blocked}
            icon={sending || busy ? <Spinner /> : <ArrowUp aria-hidden />}
          />
        </div>
      </form>
      {error ? <p className="text-ui text-danger">{error}</p> : null}
    </div>
  );
}

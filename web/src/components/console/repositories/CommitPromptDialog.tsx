"use client";

import { Button } from "@ratel/design-system/button";
import { Dialog, DialogContent } from "@ratel/design-system/dialog";
import { useCopyToClipboard } from "@ratel/design-system/use-copy-to-clipboard";
import { Check, Copy, ExternalLink } from "lucide-react";

/**
 * The commits line's Fix: a prompt built from what the project's traces send, for the customer to
 * paste into their coding agent, with Copy, and the docs as a small secondary link.
 */
export function CommitPromptDialog({
  open,
  onOpenChange,
  prompt,
  docs,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prompt: string;
  docs: string;
}) {
  const { copyStatus, copyToClipboard } = useCopyToClipboard();
  const copyLabel =
    copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Couldn't copy" : "Copy";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Send the commit with each trace"
        description="Paste this prompt into your coding agent (Claude Code, Cursor…). It makes your app send the commit it was built from."
        className="w-[min(40rem,calc(100vw-2rem))]"
        footer={
          <>
            <a
              href={docs}
              target="_blank"
              rel="noreferrer"
              className="mr-auto inline-flex items-center gap-1 self-center text-xs text-fg-muted underline-offset-2 hover:text-fg hover:underline"
            >
              Read the docs
              <ExternalLink aria-hidden className="size-3" />
            </a>
            <Button variant="primary" size="sm" onClick={() => void copyToClipboard(prompt)}>
              {copyStatus === "copied" ? (
                <Check aria-hidden className="size-3.5" />
              ) : (
                <Copy aria-hidden className="size-3.5" />
              )}
              <span aria-live="polite">{copyLabel}</span>
            </Button>
          </>
        }
      >
        <pre className="max-h-80 overflow-auto rounded-md border border-line bg-subtle p-3 font-mono text-xs whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
          {prompt}
        </pre>
      </DialogContent>
    </Dialog>
  );
}

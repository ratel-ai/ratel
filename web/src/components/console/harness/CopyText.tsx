"use client";

import { Button } from "@ratel/design-system/button";
import { useCopyToClipboard } from "@ratel/design-system/use-copy-to-clipboard";
import { Check, Copy } from "lucide-react";

/** Puts the full text on the clipboard, and says so on the button and to a screen reader. */
export function CopyText({
  text,
  label,
  variant = "secondary",
}: {
  text: string;
  label: string;
  variant?: "primary" | "secondary";
}) {
  const { copyStatus, copyToClipboard } = useCopyToClipboard();
  const said = copyStatus === "copied" ? "Copied" : copyStatus === "failed" ? "Copy failed" : null;
  return (
    <>
      <Button variant={variant} onClick={() => void copyToClipboard(text)}>
        {copyStatus === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
        {said ?? label}
      </Button>
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
    </>
  );
}

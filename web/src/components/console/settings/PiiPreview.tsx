"use client";

import { Button } from "@ratel/design-system/button";
import { Textarea } from "@ratel/design-system/input";
import { usePrefersReducedMotion } from "@ratel/design-system/use-prefers-reduced-motion";
import { useLayoutEffect, useRef, useState } from "react";
import type { PiiSettings } from "@/lib/ingest/pii/settings";
import {
  markTitle,
  PII_CODE_NOTE,
  PREVIEW_SAMPLE,
  previewOf,
} from "@/lib/ingest/pii/settings-view";

const PANE = "min-h-64 w-full rounded-md border font-mono text-xs leading-6";

/**
 * One text, as it will be stored: each masked value has a soft orange haze, and fades softly
 * between the reader's text and its mask. "Edit text" turns the same box into a text field. A reader who asked for less motion sees the masks, with the original in the tooltip.
 */
export function PreviewPane({
  settings,
  initialText = PREVIEW_SAMPLE,
}: {
  settings: PiiSettings;
  initialText?: string;
}) {
  const [text, setText] = useState(initialText);
  const [editing, setEditing] = useState(false);
  const reduced = usePrefersReducedMotion();
  const parts = previewOf(text, settings);
  const pane = useRef<HTMLPreElement>(null);
  // A mark React makes anew (a type switched, the text edited) would start its fade from zero,
  // out of step with the others. Every mark runs on the page's clock instead, so all flash together.
  useLayoutEffect(() => {
    if (pane.current) syncPreviewAnimations(pane.current);
  });

  return (
    <div
      className="flex max-w-5xl flex-col gap-2"
      data-pii-preview={editing ? "editing" : "showing"}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="text-ui text-fg-muted">
          {editing ? "Type or paste text, then show the masking." : null}
        </span>
        <Button type="button" size="sm" variant="outline" onClick={() => setEditing(!editing)}>
          {editing ? "Show masking" : "Edit text"}
        </Button>
      </div>
      {editing ? (
        <Textarea
          aria-label="Preview text"
          className={`${PANE} resize-y`}
          value={text}
          spellCheck={false}
          autoComplete="off"
          autoFocus
          onChange={(event) => setText(event.currentTarget.value)}
        />
      ) : (
        <pre
          ref={pane}
          data-preview-text
          className={`${PANE} overflow-auto whitespace-pre-wrap break-words border-line bg-raised px-2.5 py-2 text-fg`}
        >
          {parts.map((part, index) =>
            part.type ? (
              <mark
                // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
                key={index}
                data-pii-mark={part.type}
                title={
                  reduced
                    ? `${markTitle(part)}: ${part.original ?? ""} is stored as ${part.text}`
                    : `${markTitle(part)}: stored as ${part.text}`
                }
                className="pii-mark"
              >
                <span aria-hidden className="pii-flip">
                  <span data-side="original">{part.original ?? part.text}</span>
                  <span data-side="masked">{part.text}</span>
                </span>
                <span className="sr-only">{part.text}</span>
              </mark>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts are the text in order, and have no id.
              <span key={index}>{part.text}</span>
            ),
          )}
        </pre>
      )}
      <p className="text-xs text-fg-subtle">{PII_CODE_NOTE}</p>
    </div>
  );
}

/**
 * Puts every preview fade and haze under `root` on one beat: each starts at the document
 * timeline's zero, so a mark added later joins the beat and the others do not restart.
 */
export function syncPreviewAnimations(root: Element): void {
  if (typeof root.getAnimations !== "function") return;
  for (const animation of root.getAnimations({ subtree: true })) {
    const name = (animation as Partial<CSSAnimation>).animationName ?? "";
    if (name.startsWith("pii-") && animation.startTime !== 0) animation.startTime = 0;
  }
}

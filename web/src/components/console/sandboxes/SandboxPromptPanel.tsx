"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { SegmentedControl } from "@ratel/design-system/tabs";
import { useCopyToClipboard } from "@ratel/design-system/use-copy-to-clipboard";
import { Check, Copy } from "lucide-react";
import { useId } from "react";
import {
  type SandboxPromptTarget,
  type SetupPromptTarget,
  setupPrompt,
} from "@/lib/views/sandboxes/setup-prompt";

/** Who does the setup: the coding agent with a prompt, or a person with the steps. */
export type SetupView = "agent" | "human";

const SETUP_VIEWS = [
  { value: "agent", label: "Agent" },
  { value: "human", label: "Human" },
] as const;

/**
 * The Agent / Human switch over a setup: the New sandbox dialog and the onboarding's "is ready"
 * step both put it above their two views, the prompt first.
 */
export function SetupViewControl({
  value,
  onValueChange,
  className,
}: {
  value: SetupView;
  onValueChange: (view: SetupView) => void;
  className?: string;
}) {
  return (
    <SegmentedControl
      label="Who sets it up"
      options={SETUP_VIEWS}
      value={value}
      onValueChange={onValueChange}
      className={className}
    />
  );
}

/**
 * Hand a setup to the coding agent that already works in the person's repository: any variant of
 * the setup prompt, built in lib/views/sandboxes/setup-prompt.ts (pure, tested). This shows it, so
 * nobody pastes something they have not read, and copies it.
 */
export function SetupPromptPanel({
  target,
  className,
  flat,
}: {
  target: SetupPromptTarget;
  className?: string;
  /** A filled block with no border, for a page that is already one surface (the onboarding step). */
  flat?: boolean;
}) {
  // A few string joins: cheap enough to build on each render.
  const prompt = setupPrompt(target);
  const { copyStatus, copyToClipboard } = useCopyToClipboard();
  const previewId = useId();

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className={cn("overflow-hidden rounded-lg bg-rail", flat ? null : "border border-line")}>
        <pre
          id={previewId}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be reachable by keyboard.
          tabIndex={0}
          className={cn(
            "max-h-44 scroll-fade-b overflow-y-auto font-mono text-xs leading-5 break-words whitespace-pre-wrap text-fg-subtle outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset",
            flat ? "px-3 py-3 sm:p-4" : "p-4",
          )}
        >
          <code translate="no">{prompt}</code>
        </pre>
      </div>
      <button
        type="button"
        aria-controls={previewId}
        onClick={() => void copyToClipboard(prompt)}
        className={cn(buttonVariants({ variant: "primary" }), "h-10 w-full text-sm")}
      >
        {copyStatus === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />}
        <span aria-live="polite">
          {copyStatus === "copied"
            ? "Copied. Paste it into your coding agent"
            : copyStatus === "failed"
              ? "Copy failed. Select the prompt and copy it"
              : "Copy this prompt for your agent"}
        </span>
      </button>
    </div>
  );
}

/** The quick way of the New sandbox dialog: the `push` variant of the setup prompt. */
export function SandboxPromptPanel({
  className,
  projectName,
  projectId,
  ratelUrl,
  connectCode,
}: SandboxPromptTarget & { className?: string }) {
  return (
    <SetupPromptPanel
      className={className}
      target={{ variant: "push", projectName, projectId, ratelUrl, connectCode }}
    />
  );
}

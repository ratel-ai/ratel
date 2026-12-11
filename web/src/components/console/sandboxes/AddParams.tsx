"use client";

import { paramsPrompt } from "@/lib/views/sandboxes/playground-chat";
import { CopyChangeButton } from "../fixes/CopyChangeButton";

/** What a version with no params shows: where they go, and the prompt that adds them. */
export function AddParams({ sandbox }: { sandbox: string }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="text-xs text-fg-muted">
        No params yet. Declare them in <code className="font-mono">ratel.yaml</code> to run this
        agent with another model or setting from the Playground.
      </p>
      <CopyChangeButton
        text={paramsPrompt(sandbox)}
        label="Copy prompt to add params"
        variant="secondary"
      />
    </div>
  );
}

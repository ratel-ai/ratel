"use client";

import { Button } from "@ratel/design-system/button";
import { Sparkles } from "lucide-react";
import { type AgentAsks, useAgentAsks } from "./AgentAsks";

/**
 * "Ask the agent about this issue" (RC-2068): opens the Project Agent's small chat on this page
 * with the issue filled in. Shown only where the `agents` flag shows the agent: without its
 * provider there is nothing to open, and nothing renders.
 */
export function AskAboutIssue({ text }: { text: string }) {
  const asks = useAgentAsks();
  if (!asks) return null;
  return <AskAboutIssueButton text={text} onAsk={asks.ask} sending={asks.sending} />;
}

/** The button itself, for a given way to ask. */
export function AskAboutIssueButton({
  text,
  onAsk,
  sending,
}: {
  text: string;
  onAsk: AgentAsks["ask"];
  sending: boolean;
}) {
  return (
    <Button
      size="sm"
      variant="secondary"
      className="self-start"
      data-ask-agent-issue=""
      disabled={sending}
      onClick={() => void onAsk(text, "interactive")}
    >
      <Sparkles aria-hidden className="size-3.5" />
      Ask the agent about this issue
    </Button>
  );
}

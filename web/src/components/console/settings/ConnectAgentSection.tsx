"use client";

import { Button } from "@ratel/design-system/button";
import { CodeBlock } from "@ratel/design-system/code";
import { Section } from "@ratel/design-system/section";
import { Callout } from "@ratel/design-system/states";
import { Terminal } from "lucide-react";
import { useState, useTransition } from "react";
import { createConnectCodeAction } from "@/app/(console)/project/[projectId]/settings/api-keys/connect-actions";
import { connectCommands } from "@/lib/console/connect/commands";

const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Settings > API keys: a single-use code a coding agent trades for an ingest key, which goes
 * straight into `.env`. The code is shown here once; the key never is.
 */
export function ConnectAgentSection({
  projectId,
  origin,
  restricted,
}: {
  projectId: string;
  /** This install's origin, for the init.sh line. */
  origin: string;
  /** A support session, or no new keys for now: no code is minted. */
  restricted: boolean;
}) {
  const [minted, setMinted] = useState<{ code: string; expiresAt: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function mint() {
    setError(null);
    startTransition(async () => {
      const result = await createConnectCodeAction(projectId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setMinted({ code: result.code, expiresAt: result.expiresAt });
    });
  }

  const commands = minted ? connectCommands(origin, minted.code) : null;
  return (
    <Section
      title="Connect a coding agent"
      description="A single-use code your coding agent trades for an ingest key, written to .env. The key never shows in the chat or the terminal."
      actions={
        <Button onClick={mint} disabled={restricted || pending}>
          <Terminal aria-hidden />
          {minted ? "Create another code" : "Create connect code"}
        </Button>
      }
    >
      {error ? <Callout tone="danger">{error}</Callout> : null}
      {minted && commands ? (
        <>
          <p className="text-ui text-fg-muted">
            <code translate="no" className="font-mono font-semibold text-fg">
              {minted.code}
            </code>{" "}
            works once, until {TIME.format(new Date(minted.expiresAt))}. Run one of these in the
            project's folder:
          </p>
          <CodeBlock
            samples={[
              { label: "ratel CLI", code: commands.cli },
              { label: "No Node (sh)", code: commands.sh },
            ]}
          />
        </>
      ) : null}
    </Section>
  );
}

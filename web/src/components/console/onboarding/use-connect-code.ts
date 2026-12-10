"use client";

import { useEffect, useRef, useState } from "react";
import { createConnectCodeAction } from "@/app/(console)/project/[projectId]/settings/api-keys/connect-actions";
import type { MintConnectCodeState } from "@/lib/console/connect/console";
import { connectCodeRefreshIn, liveConnectCode } from "@/lib/console/connect/onboarding";

/**
 * A connect code for the traces prompt (`agentConnect`): minted when the Agent view shows, again a
 * minute before it expires. The agent trades it for a key that goes straight into `.env`. A refused
 * mint (the switch off, a support session) leaves the prompt without one.
 */
export function useConnectCode(projectId: string, active: boolean): string | undefined {
  const [minted, setMinted] = useState<{ state: MintConnectCodeState; at: number } | null>(null);
  const minting = useRef(false);

  useEffect(() => {
    if (!active || minted || minting.current) return;
    minting.current = true;
    createConnectCodeAction(projectId)
      .catch((): MintConnectCodeState => ({ ok: false, error: "" }))
      .then((state) => setMinted({ state, at: Date.now() }))
      .finally(() => {
        minting.current = false;
      });
  }, [active, minted, projectId]);

  useEffect(() => {
    if (!minted?.state.ok) return;
    const timer = window.setTimeout(
      () => setMinted(null),
      connectCodeRefreshIn(minted.state, Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [minted]);

  return minted ? liveConnectCode(minted.state, minted.at) : undefined;
}

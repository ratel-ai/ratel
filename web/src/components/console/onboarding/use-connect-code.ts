"use client";

import { useEffect, useRef, useState } from "react";
import { createConnectCodeAction } from "@/app/(console)/project/[projectId]/settings/api-keys/connect-actions";
import type { MintConnectCodeState } from "@/lib/console/connect/console";
import { connectCodeRefreshIn, liveConnectCode } from "@/lib/console/connect/onboarding";
import type { ConnectCodeState } from "@/lib/console/onboarding/traces-key";

/**
 * A connect code for the traces prompt (`agentConnect`): minted when the Agent view shows, again a
 * minute before it expires. The agent trades it for a key that goes straight into `.env`. A refused
 * mint (the switch off, a support session) leaves the prompt without one. `minting` is true while
 * a code is on its way.
 */
export function useConnectCode(projectId: string, active: boolean): ConnectCodeState {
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

  if (!minted) return { minting: active };
  return { code: liveConnectCode(minted.state, minted.at), minting: false };
}

"use client";

import { useEffect, useRef, useState } from "react";
import { createConnectCodeAction } from "@/app/(console)/project/[projectId]/settings/api-keys/connect-actions";
import type { ConnectAccess } from "@/lib/console/connect/access";
import type { MintConnectCodeState } from "@/lib/console/connect/console";
import { connectCodeRefreshIn, liveConnectCode } from "@/lib/console/connect/onboarding";

const TRACES_ONLY: ConnectAccess = { sandboxes: false };

/** The code once it is there, and whether one is on its way: the key does not flash meanwhile. */
export type ConnectCodeState = { code?: string; minting: boolean };

/**
 * A connect code for the traces prompt (`agentConnect`): minted when the prompt shows, again a
 * minute before it expires. The agent trades it for a key that goes straight into `.env` and that
 * sends traces only. A refused mint (the switch off, a support session) leaves the prompt without
 * one.
 */
export function useConnectCode(projectId: string, active: boolean): ConnectCodeState {
  const [minted, setMinted] = useState<{ state: MintConnectCodeState; at: number } | null>(null);
  const minting = useRef(false);

  useEffect(() => {
    if (!active || minted || minting.current) return;
    minting.current = true;
    createConnectCodeAction(projectId, TRACES_ONLY)
      .catch((): MintConnectCodeState => ({ ok: false, error: "" }))
      .then((state) => {
        minting.current = false;
        setMinted({ state, at: Date.now() });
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

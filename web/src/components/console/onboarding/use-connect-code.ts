"use client";

import { useEffect, useRef, useState } from "react";
import { createConnectCodeAction } from "@/app/(console)/project/[projectId]/settings/api-keys/connect-actions";
import type { ConnectAccess } from "@/lib/console/connect/access";
import type { MintConnectCodeState } from "@/lib/console/connect/console";
import { connectCodeRefreshIn, liveConnectCode } from "@/lib/console/connect/onboarding";
import type { ConnectCodeState } from "@/lib/console/onboarding/traces-key";

/**
 * A connect code for the traces prompt (`agentConnect`): minted when the Agent view shows, again a
 * minute before it expires. The agent trades it for a key that goes straight into `.env`. A refused
 * mint (the switch off, a support session) leaves the prompt without one. `minting` is true while
 * a code is on its way. A change of `push` (whether the key may push sandboxes) mints a new code.
 */
export function useConnectCode(projectId: string, active: boolean, push = false): ConnectCodeState {
  const [minted, setMinted] = useState<{
    state: MintConnectCodeState;
    at: number;
    push: boolean;
  } | null>(null);
  const minting = useRef(false);
  const current = minted?.push === push ? minted : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a code minted for the other `push` lands in `minted` while `current` stays null; it must mint again.
  useEffect(() => {
    if (!active || current || minting.current) return;
    minting.current = true;
    const access: ConnectAccess = { sandboxes: push };
    createConnectCodeAction(projectId, access)
      .catch((): MintConnectCodeState => ({ ok: false, error: "" }))
      .then((state) => {
        // Free before the state lands: a switch flipped meanwhile mints again on that render.
        minting.current = false;
        setMinted({ state, at: Date.now(), push });
      });
  }, [active, current, minted, projectId, push]);

  useEffect(() => {
    if (!minted?.state.ok) return;
    const timer = window.setTimeout(
      () => setMinted(null),
      connectCodeRefreshIn(minted.state, Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [minted]);

  if (!current) return { minting: active };
  return { code: liveConnectCode(current.state, current.at), minting: false };
}

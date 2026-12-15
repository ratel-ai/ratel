import type { SetupPromptTarget } from "@/lib/views/sandboxes/setup-prompt";
import type { MintConnectCodeState } from "./console";

/**
 * The onboarding "is ready" step: its Agent view mints a connect code and puts it in the traces
 * prompt, so the coding agent saves the key in `.env` with `ratel connect` and the key never
 * enters the prompt or the chat. When the mint is refused (a support session, no key allowance),
 * the prompt is the one without a code.
 */

/** A minted code stops being handed out a minute before it expires, so an agent has time to use it. */
export const CONNECT_CODE_MARGIN_MS = 60_000;

/** The code to put in the prompt, while it is still good; undefined for a refused mint. */
export function liveConnectCode(
  minted: MintConnectCodeState | null,
  now: number,
): string | undefined {
  if (!minted?.ok) return undefined;
  return now < Date.parse(minted.expiresAt) - CONNECT_CODE_MARGIN_MS ? minted.code : undefined;
}

/** Milliseconds until a fresh code is due (0: now). */
export function connectCodeRefreshIn(
  minted: Extract<MintConnectCodeState, { ok: true }>,
  now: number,
): number {
  return Math.max(0, Date.parse(minted.expiresAt) - CONNECT_CODE_MARGIN_MS - now);
}

export interface OnboardingTracesInput {
  id: string;
  name: string;
  slug: string;
  ratelUrl: string;
  ingestUrl: string;
  captureContent: boolean;
  connectCode?: string;
}

/** The traces prompt's target. It takes no key: the prompt carries the code, never the key. */
export function onboardingTracesTarget(input: OnboardingTracesInput): SetupPromptTarget {
  return {
    variant: "traces",
    projectName: input.name,
    projectId: input.id,
    ratelUrl: input.ratelUrl,
    serviceName: input.slug,
    endpoint: input.ingestUrl,
    captureContent: input.captureContent,
    ...(input.connectCode ? { connectCode: input.connectCode } : {}),
  };
}

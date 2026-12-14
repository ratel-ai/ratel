/**
 * Whether the traces step shows the API key. The Agent view's prompt runs `ratel connect` with a
 * connect code, which saves the key itself, so the key shows only in the Human view or when no
 * code could be made (`agentConnect` off, a refused mint). While a code is being made it stays
 * hidden, so it does not flash.
 */
export type ConnectCodeState = { code?: string; minting: boolean };

export function tracesKeyShown(input: {
  view: "agent" | "human";
  connect: ConnectCodeState;
}): boolean {
  if (input.view === "human") return true;
  return !input.connect.minting && !input.connect.code;
}

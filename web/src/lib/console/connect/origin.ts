import type { ConnectOrigin } from "./queries";

/** How `ratel connect` made a key, as the API keys page and `list_api_keys` say it. */
export type KeyMadeWith = {
  via: "connect_code" | "connect_device";
  /** The machine it was issued to, as it named itself. */
  host: string | null;
  /** When the key was issued (ISO). */
  at: string | null;
  /** The address the claim or the poll came from. */
  from: string | null;
};

export function keyMadeWith(origin: ConnectOrigin): KeyMadeWith {
  return {
    via: origin.kind === "code" ? "connect_code" : "connect_device",
    host: origin.host,
    at: origin.usedAt?.toISOString() ?? null,
    from: origin.usedFrom,
  };
}

/** By key id, for the keys `ratel connect` made. */
export function keysMadeWith(origins: readonly ConnectOrigin[]): Map<string, KeyMadeWith> {
  return new Map(origins.map((origin) => [origin.apiKeyId, keyMadeWith(origin)]));
}

/** The line under the key's name, which already names the host: "Connect code · from 203.0.113.9". */
export function madeWithLabel(made: KeyMadeWith): string {
  const how = made.via === "connect_code" ? "Connect code" : "Device approval";
  return made.from ? `${how} · from ${made.from}` : how;
}

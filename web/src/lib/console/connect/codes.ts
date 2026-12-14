import { createHash, randomBytes, randomInt } from "node:crypto";
import { API_KEY_NAME_MAX_LEN } from "@/lib/platform/api-keys";

/**
 * The secrets of `ratel connect` (contract v1): the connect code a person mints in the console,
 * and the device flow's pair (RFC 8628), a long secret device code the CLI polls with and a short
 * user code a person types on /connect. Only hashes are stored.
 */

/** Crockford base32: no I, L, O or U. */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** RFC 8628 §6.1: consonants only, so a user code spells no word and reads the same aloud. */
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";

export const CONNECT_CODE_PATTERN = /^RC-[0-9A-HJKMNP-TV-Z]{8}$/;
export const DEVICE_CODE_PREFIX = "rcd_";
const DEVICE_CODE_PATTERN = /^rcd_[A-Za-z0-9_-]{43}$/;
const USER_CODE_PATTERN = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;

/** How long a connect code, or a device's request, stays good. */
export const CONNECT_TTL_MS = 15 * 60 * 1000;
/** Seconds the CLI waits between two polls of the device token. */
export const DEVICE_POLL_INTERVAL_S = 5;

function pick(alphabet: string, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) out += alphabet[randomInt(alphabet.length)];
  return out;
}

/** "RC-" and 8 random Crockford characters: 40 bits, good for 15 minutes and one claim. */
export function generateConnectCode(): string {
  return `RC-${pick(CROCKFORD, 8)}`;
}

/**
 * A connect code as typed or pasted, in its one stored spelling; null when it is not one. Case and
 * surrounding space are forgiven, the dash may be left out, and I, L and O read as 1, 1 and 0.
 */
export function parseConnectCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toUpperCase();
  const match = /^RC-?([0-9A-Z]{8})$/.exec(trimmed);
  if (!match) return null;
  const body = match[1].replace(/[IL]/g, "1").replace(/O/g, "0");
  const code = `RC-${body}`;
  return CONNECT_CODE_PATTERN.test(code) ? code : null;
}

/** The short code a person compares and types: `WDJB-MJHT`. */
export function generateUserCode(): string {
  return `${pick(USER_CODE_ALPHABET, 4)}-${pick(USER_CODE_ALPHABET, 4)}`;
}

export function parseUserCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const letters = raw.toUpperCase().replace(/[\s-]/g, "");
  if (letters.length !== 8) return null;
  const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
  return USER_CODE_PATTERN.test(code) ? code : null;
}

/** The CLI's polling secret: 256 random bits. */
export function generateDeviceCode(): string {
  return `${DEVICE_CODE_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function parseDeviceCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return DEVICE_CODE_PATTERN.test(trimmed) ? trimmed : null;
}

/** How a connect code or device code is stored and looked up. */
export function hashConnectSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

const NAME_PREFIX = "ratel connect · ";

/** "ratel connect · <host> · <date>", cut in the host so it fits a key name. */
export function connectKeyName(host: string | null, at: Date): string {
  const day = ` · ${at.toISOString().slice(0, 10)}`;
  const shown = host?.trim() || "unknown host";
  const room = API_KEY_NAME_MAX_LEN - NAME_PREFIX.length - day.length;
  const fitted = shown.length > room ? `${shown.slice(0, room - 1)}…` : shown;
  return `${NAME_PREFIX}${fitted}${day}`;
}

/** A host name as the CLI sends it: printable, one line, at most 100 characters; null otherwise. */
export function parseHost(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[^\x20-\x7e]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 100);
}

/** A project's name a CLI suggests: printable, one space between words, at most 60 characters. */
export function parseProjectName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .replace(/\s+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .trim()
    .slice(0, 60)
    .trim();
  return cleaned.length >= 2 ? cleaned : null;
}

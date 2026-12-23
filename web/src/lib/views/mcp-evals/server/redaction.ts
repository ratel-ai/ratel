import { storable } from "@/lib/platform/storable";
import { redact } from "../../sandboxes/domain/contract";

/**
 * What a server sends back can hold a secret of its profile, also in another form: the server
 * decides what it prints. So Ratel replaces the value and its usual encodings, in each text, key
 * and name. A server can still hide a value in a form that nobody can list. For that reason only
 * an admin changes what such a server runs and what it can reach (`service.ts#saveProfile`).
 */

/** A shorter text would hide common words. */
const MIN_ENCODED_CHARS = 6;
const MAX_DEPTH = 100;

/** The texts to replace for these secrets. */
export function hiddenForms(secrets: readonly string[]): string[] {
  const forms = secrets.flatMap((secret) => {
    const bytes = Buffer.from(secret);
    const hex = bytes.toString("hex");
    const encoded = [
      JSON.stringify(secret).slice(1, -1),
      encodeURIComponent(secret),
      hex,
      hex.toUpperCase(),
      ...inBase64(bytes),
    ];
    return [secret, ...encoded.filter((form) => form.length >= MIN_ENCODED_CHARS)];
  });
  return [...new Set(forms)];
}

/** The value with each hidden text replaced: in the texts and in the keys. */
export function redactDeep(value: unknown, hidden: readonly string[], depth = 0): unknown {
  if (depth > MAX_DEPTH) return "[too deep]";
  if (typeof value === "string") return redact(storable(value), hidden);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, hidden, depth + 1));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      redact(storable(key), hidden),
      redactDeep(item, hidden, depth + 1),
    ]),
  );
}

/**
 * The base64 of the bytes at each of the 3 places where they can start in a longer text, without
 * the characters that also hold bits of their neighbours.
 */
function inBase64(bytes: Buffer): string[] {
  return [0, 1, 2].flatMap((before) => {
    const text = Buffer.concat([Buffer.alloc(before), bytes])
      .toString("base64")
      .replace(/=+$/, "");
    const whole = Math.floor(((before + bytes.length) * 8) / 6);
    const core = text.slice(Math.ceil((before * 8) / 6), whole);
    return [core, core.replaceAll("+", "-").replaceAll("/", "_")];
  });
}

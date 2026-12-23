import { storable } from "@/lib/platform/storable";
import { REDACTED } from "../../sandboxes/domain/contract";

/**
 * What a server sends back can hold a secret of its profile, also in another form: the server
 * decides what it prints. So Ratel replaces the value and its usual encodings, in each text, key
 * and name. A server can still hide a value in a form that nobody can list. For that reason only
 * an admin changes what such a server runs and what it can reach (`service.ts#saveProfile`).
 */

/** A shorter text would hide common words. */
const MIN_ENCODED_CHARS = 6;
const MAX_DEPTH = 100;
const MAX_EXPRESSION_FORM = 1_000;

export type Redaction = {
  /** Whether there is a secret to hide. */
  secrets: boolean;
  /** The text with each secret replaced, as Postgres can keep it. */
  text(value: string): string;
  /** The value with each secret replaced: in its texts and in its keys. */
  deep(value: unknown): unknown;
};

/**
 * The redaction of one run. It is one expression for all forms of all secrets, made once: a server
 * can answer with some hundred thousand short texts, and the worker does other work too.
 */
export function redactionOf(secrets: readonly string[]): Redaction {
  const forms = formsOf(secrets.filter((secret) => secret !== ""));
  // The longest first: a secret can start with another one.
  forms.sort((a, b) => b.length - a.length);
  // An expression has a size limit. A long form is looked for only in a text that can hold it.
  const long = forms.filter((form) => form.length > MAX_EXPRESSION_FORM);
  const short = forms.slice(long.length).map((form) => form.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  const hidden = short.length > 0 ? new RegExp(short.join("|"), "g") : null;
  // What Postgres cannot keep goes first: a NUL inside a secret would hide it.
  const text = (value: string) => {
    let kept = storable(value);
    for (const form of long) {
      if (kept.length >= form.length) kept = kept.replaceAll(form, REDACTED);
    }
    return hidden ? kept.replace(hidden, REDACTED) : kept;
  };
  const deep = (value: unknown, depth = 0): unknown => {
    if (depth > MAX_DEPTH) return "[too deep]";
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map((item) => deep(item, depth + 1));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [text(key), deep(item, depth + 1)]),
    );
  };
  return { secrets: forms.length > 0, text, deep: (value) => deep(value) };
}

/** The texts to replace for these secrets. */
function formsOf(secrets: readonly string[]): string[] {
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

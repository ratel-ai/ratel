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
const MAX_START_CHARS = 200;

export type Redaction = {
  /** Whether there is a secret to hide. */
  secrets: boolean;
  /** The text with each secret replaced, as Postgres can keep it. */
  text(value: string): string;
  /**
   * The end of a longer text that began before this one. A cut can go through a secret, and the
   * rest of it is no form that `text` knows: so the first characters go, as many as the longest form.
   */
  cut(value: string): string;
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
  // The expression has only the start of a long form. A crafted secret of 32 KB could make a search
  // for all of it slow at each place of the text.
  const long = Map.groupBy(
    forms.filter((form) => form.length > MAX_START_CHARS),
    (form) => form.slice(0, MAX_START_CHARS),
  );
  const starts = new Set(forms.map((form) => form.slice(0, MAX_START_CHARS)));
  const escaped = [...starts].map((start) => start.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  const hidden = escaped.length > 0 ? new RegExp(escaped.join("|"), "g") : null;
  // What Postgres cannot keep goes first: a NUL inside a secret would hide it.
  // `from`: what is before this place goes, and a secret that goes over it goes in full.
  const text = (value: string, from = 0) => {
    const kept = storable(value);
    if (!hidden) return kept.slice(from);
    hidden.lastIndex = 0;
    let out = "";
    let at = 0;
    for (let found = hidden.exec(kept); found; found = hidden.exec(kept)) {
      const [start] = found;
      if (found.index >= from) out += kept.slice(Math.max(at, from), found.index) + REDACTED;
      at = found.index + sharedLength(kept, found.index, start, long.get(start) ?? []);
      hidden.lastIndex = at;
    }
    return out + kept.slice(Math.max(at, from));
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
  const longest = forms[0]?.length ?? 0;
  const cut = (value: string) => text(value, longest);
  return {
    secrets: forms.length > 0,
    text: (value) => text(value),
    cut,
    deep: (value) => deep(value),
  };
}

/**
 * How much of the text from here on is of one of these forms, which all begin with `start`. Also
 * the first part of a form goes, and each character is read one time for each form at most.
 */
function sharedLength(text: string, from: number, start: string, forms: readonly string[]) {
  let longest = start.length;
  for (const form of forms) {
    let length = start.length;
    while (length < form.length && text.charCodeAt(from + length) === form.charCodeAt(length)) {
      length += 1;
    }
    longest = Math.max(longest, length);
  }
  return longest;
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

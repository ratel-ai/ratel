import { type PiiType, piiTypeInfo } from "@/lib/ingest/pii/catalogue";
import { sha256Hex } from "@/lib/ingest/pii/hash";
import type { PiiPolicy } from "@/lib/ingest/pii/types";

/**
 * What a found value becomes. Three styles:
 *
 * - `label`: `[EMAIL]`.
 * - `partial`: enough of the value to tell two apart at a glance (`a***@e***.com`, the last four
 *   digits of a card). A type with no safe partial form gets its label.
 * - `hashed`: `[EMAIL_3f9a1c]`. The same value gives the same token in one project, so a reader
 *   can follow one person through a trace without seeing who it is.
 *
 * A secret is a label in every style: no part of a key is safe to show, and a token of a key
 * would let a reader test a guess.
 */

/** Hex characters of a hashed token. Short on purpose: it tells values apart, it does not name them. */
const TOKEN = 6;
/** For a session or user id, where two users must not share a token. */
const LONG_TOKEN = 16;

export function label(type: PiiType): string {
  return `[${piiTypeInfo(type).placeholder}]`;
}

/** Spaces, case and separators do not make a different email or a different card. */
function canonical(value: string): string {
  const text = value.trim().toLowerCase();
  return /[a-z@]/.test(text) ? text : text.replace(/[\s().-]/g, "");
}

export function hashedLabel(type: PiiType, value: string, salt: string, long = false): string {
  const token = sha256Hex(`${salt}\u0000${type}\u0000${canonical(value)}`);
  return `[${piiTypeInfo(type).placeholder}_${token.slice(0, long ? LONG_TOKEN : TOKEN)}]`;
}

/** Letters and digits as `*`, except the last `keep`; separators stay. */
function starExceptLast(value: string, keep: number): string {
  let left = [...value].filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length - keep;
  return [...value].map((ch) => (/[\p{L}\p{N}]/u.test(ch) && left-- > 0 ? "*" : ch)).join("");
}

function partial(type: PiiType, value: string): string {
  const kind = piiTypeInfo(type).partial;
  if (kind === "email") {
    const at = value.lastIndexOf("@");
    const dot = value.lastIndexOf(".");
    if (at < 1 || dot < at) return label(type);
    return `${value[0]}***@${value[at + 1]}***${value.slice(dot)}`;
  }
  if (kind === "last4" || kind === "last2") {
    const keep = kind === "last4" ? 4 : 2;
    const count = [...value].filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length;
    // Too short to hide anything once the end is shown.
    return count < keep * 2 ? label(type) : starExceptLast(value, keep);
  }
  if (kind === "initial") {
    return value
      .split(/(\s+)/)
      .map((word) => (/^\s*$/.test(word) ? word : `${[...word][0]}***`))
      .join("");
  }
  if (kind === "ip") {
    const v4 = value.split(".");
    if (v4.length === 4) return `${v4[0]}.${v4[1]}.*.*`;
    const v6 = value.split(":");
    return v6.length > 2 ? `${v6[0]}:${v6[1]}:****` : label(type);
  }
  return label(type);
}

export function maskValue(type: PiiType, value: string, policy: Pick<PiiPolicy, "style" | "salt">) {
  if (policy.style === "label" || piiTypeInfo(type).group === "secret") return label(type);
  if (policy.style === "hashed") return hashedLabel(type, value, policy.salt);
  return partial(type, value);
}

/** A session or user id that is PII: one long token for the whole value, in every style. */
export function maskIdentity(type: PiiType, value: string, policy: Pick<PiiPolicy, "salt">) {
  return hashedLabel(type, value, policy.salt, true);
}

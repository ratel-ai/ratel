import { type PiiType, piiTypeInfo } from "@/lib/ingest/pii/catalogue";
import { hmacSha256Hex } from "@/lib/ingest/pii/hash";
import { CUSTOM_TYPE, type PiiFinding, type PiiPolicy } from "@/lib/ingest/pii/types";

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
 * would let a reader test a guess. So is a CVV: it must not be kept in any form.
 *
 * A birth date, a national id and a card number have no token either (`hasToken`).
 */

/** Hex characters of a hashed token. Short on purpose: it tells values apart, it does not name them. */
const TOKEN = 6;
const NO_TOKEN: ReadonlySet<PiiType> = new Set<PiiType>([
  "DATE_OF_BIRTH",
  "CREDIT_CARD",
  "CARD_CVV",
  "CARD_EXPIRY",
]);
/** For a session or user id, where two users must not share a token. */
const LONG_TOKEN = 16;

export function label(type: PiiType): string {
  return `[${piiTypeInfo(type).placeholder}]`;
}

const EDGES = /^[\s.,;:!?"'…]+|[\s.,;:!?"'…]+$/g;

/** A value without the punctuation of the sentence around it: `3 Elm Road, York.` */
export function trimEdges(value: string): string {
  return value.replace(EDGES, "") || value;
}

/** Spaces, case, separators and a full stop at the end do not make a different value. */
function canonical(value: string): string {
  const text = trimEdges(value).toLowerCase();
  return /[a-z@]/.test(text) ? text : text.replace(/[\s().-]/g, "");
}

/** A token of the value under the key; its label alone when there is no key. */
export function hashedLabel(
  type: PiiType,
  value: string,
  key: string | null,
  long = false,
): string {
  if (key === null) return label(type);
  const token = hmacSha256Hex(key, `${type}\u0000${canonical(value)}`);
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

/**
 * Whether a value of this type can be told from another by a token. Who can send a trace and read
 * it can try values until a token matches: a century has 36,500 birth dates, and a national id has
 * few digits. For these and for a card, what a reader learns is not worth it.
 */
export function hasToken(type: PiiType): boolean {
  const { group } = piiTypeInfo(type);
  return group !== "secret" && group !== "government" && !NO_TOKEN.has(type);
}

export function maskValue(type: PiiType, value: string, policy: Pick<PiiPolicy, "style" | "salt">) {
  if (policy.style === "label" || type === "CARD_CVV" || piiTypeInfo(type).group === "secret") {
    return label(type);
  }
  if (policy.style === "hashed") {
    return hasToken(type) ? hashedLabel(type, value, policy.salt) : label(type);
  }
  return partial(type, value);
}

/** A session or user id that is PII: one long token for the whole value, in every style. */
function maskIdentity(type: PiiType, value: string, policy: Pick<PiiPolicy, "salt">) {
  return hashedLabel(type, value, policy.salt, true);
}

/**
 * A project's own rule is masked as its label in every style but `hashed`: `[POLICY_NUMBER]`, or
 * `[POLICY_NUMBER_3f9a1c]`. Partial is no safe form for a value Ratel knows nothing about.
 */
function customMask(
  label: string,
  value: string,
  policy: Pick<PiiPolicy, "style" | "salt">,
  long: boolean,
) {
  if ((policy.style !== "hashed" && !long) || policy.salt === null) return `[${label}]`;
  const token = hmacSha256Hex(policy.salt, `${CUSTOM_TYPE}:${label}\u0000${canonical(value)}`);
  return `[${label}_${token.slice(0, long ? LONG_TOKEN : TOKEN)}]`;
}

/** What one finding's value becomes, built-in or the project's own. */
export function maskFinding(
  finding: Pick<PiiFinding, "type" | "label">,
  value: string,
  policy: Pick<PiiPolicy, "style" | "salt">,
): string {
  if (finding.type === CUSTOM_TYPE)
    return customMask(finding.label ?? CUSTOM_TYPE, value, policy, false);
  return maskValue(finding.type, value, policy);
}

/** A session or user id, built-in or the project's own: one long token for the whole value. */
export function maskIdentityFinding(
  finding: Pick<PiiFinding, "type" | "label">,
  value: string,
  policy: Pick<PiiPolicy, "style" | "salt">,
): string {
  if (finding.type === CUSTOM_TYPE)
    return customMask(finding.label ?? CUSTOM_TYPE, value, policy, true);
  return maskIdentity(finding.type, value, policy);
}

import type { LimitNotice } from "@/lib/contracts/entitlements";
import { type MetricDimension, propertyOf } from "@/lib/contracts/query";

/**
 * The trace properties a form offers (RTL-396): in the Filter and Group by dropdowns of a metric,
 * under a heading of their own, and in the completion of the RQL field. An indexed property can be
 * picked, with the most frequent values of the range for its filter. A detected one is shown off:
 * picking it says it must be indexed first, and, when the project has no room to index one more of
 * its own, the edition's notice of the limit. A standard property that is a column of every trace
 * is a built-in field, not one of these. Pure and safe for the browser; `property-choices.ts` reads it on the server.
 */

/** A value of a property, and the traces of the range that hold it. */
export interface PropertyValue {
  value: string;
  count: number;
}

export interface PropertyChoices {
  /** The indexed properties, the most seen first, each with its most frequent values (50). */
  indexed: { name: string; values: PropertyValue[] }[];
  /** The detected ones: shown off, with why. */
  detected: { name: string; source: "standard" | "user" }[];
  /** Why no more property of the project's own can be indexed; null while there is room. */
  notice: LimitNotice | null;
}

/** No property: the forms show the built-in fields only. */
export const NO_PROPERTIES: PropertyChoices = {
  indexed: [],
  detected: [],
  notice: null,
};

/** How a dropdown value names a property, apart from a built-in field. */
const PROPERTY_PREFIX = "property:";

/** The heading of the properties in a dropdown. */
export const PROPERTIES_HEADING = "Trace properties";

/** Why a detected property cannot be picked: what the tooltip says, with its link. */
export interface PropertyBlock {
  name: string;
  message: string;
  link: { href: string; label: string };
}

/** The section of project settings that lists the properties, opened on one of them. */
export function propertySettingsHref(projectId: string, name: string): string {
  return `/project/${encodeURIComponent(projectId)}/settings?property=${encodeURIComponent(name)}#trace-properties`;
}

/**
 * Why a property cannot be picked, or null when it is indexed: it needs indexing, and at the limit
 * a property of the project's own needs room first.
 */
export function propertyBlock(
  projectId: string,
  choices: PropertyChoices,
  name: string,
): PropertyBlock | null {
  if (choices.indexed.some((property) => property.name === name)) return null;
  const message = `${name} must be indexed first to filter and group by it.`;
  const href = propertySettingsHref(projectId, name);
  if (choices.notice && isOwn(choices, name))
    return {
      name,
      message: `${message} ${choices.notice.message}`,
      link: noticeLink(choices.notice, href),
    };
  return { name, message, link: { href, label: "Index it in project settings" } };
}

/** What a widget on a property that is no longer indexed says to do, with its link. */
export function stoppedPropertyFix(
  projectId: string,
  choices: PropertyChoices,
  name: string,
): Omit<PropertyBlock, "name"> {
  const href = propertySettingsHref(projectId, name);
  if (choices.notice && isOwn(choices, name))
    return { message: choices.notice.message, link: noticeLink(choices.notice, href) };
  return {
    message: "Index it again to see them.",
    link: { href, label: "Index it in project settings" },
  };
}

/** The note under the RQL field: the keys of the text to index first, and the link that does it. */
export interface IndexNotice {
  keys: string[];
  message: string;
  link: { href: string; label: string };
}

/**
 * The note of the keys that the RQL text must have indexed before it runs (`rqlKeysToIndex`), or
 * null when there are none. One key links to its row of the trace properties, more keys to the
 * section. With a key of the project's own (a detected user property, or a custom span attribute)
 * and no room to index it, the note adds the notice of the limit and takes its link.
 */
export function indexNotice(
  projectId: string,
  choices: PropertyChoices,
  found: readonly { key: string; as: "property" | "attribute" }[],
): IndexNotice | null {
  const keys = [...new Set(found.map(({ key }) => key))];
  const [first] = keys;
  if (first === undefined) return null;
  const message = `${listed(keys)} must be indexed before this query can run.`;
  const one = keys.length === 1;
  const href = one
    ? propertySettingsHref(projectId, first)
    : `/project/${encodeURIComponent(projectId)}/settings#trace-properties`;
  if (choices.notice && found.some(({ key, as }) => as === "attribute" || isOwn(choices, key)))
    return {
      keys,
      message: `${message} ${choices.notice.message}`,
      link: noticeLink(choices.notice, href),
    };
  return {
    keys,
    message,
    link: { href, label: `Index ${one ? "it" : "them"} in project settings` },
  };
}

/** One option of a dropdown: a property under the heading, off when it is only detected. */
export interface PropertyOption {
  value: string;
  label: string;
  group: string;
  muted?: boolean;
  detail?: string;
}

/**
 * The properties as options of a Filter or Group by dropdown: the indexed ones, then the detected
 * ones, off with "not indexed". `taken` are values the dropdown shows elsewhere already.
 */
export function propertyOptions(
  choices: PropertyChoices,
  taken: readonly string[] = [],
): PropertyOption[] {
  const option = (name: string): PropertyOption => ({
    value: `${PROPERTY_PREFIX}${name}`,
    label: name,
    group: PROPERTIES_HEADING,
  });
  return [
    ...choices.indexed.map(({ name }) => option(name)),
    ...choices.detected.map(({ name }) => ({
      ...option(name),
      muted: true,
      detail: "not indexed",
    })),
  ].filter(({ value }) => !taken.includes(value));
}

/** The value of a dimension in a dropdown: its name, or `property:<name>` for a property. */
export function dimensionValue(dimension: MetricDimension): string {
  const property = propertyOf(dimension);
  return property === undefined ? (dimension as string) : `${PROPERTY_PREFIX}${property}`;
}

/** The dimension of a dropdown value. */
export function dimensionOfValue(value: string): MetricDimension {
  return value.startsWith(PROPERTY_PREFIX)
    ? { property: value.slice(PROPERTY_PREFIX.length) }
    : (value as MetricDimension);
}

/** The property a dropdown value names, or undefined for a built-in field. */
export function propertyOfValue(value: string): string | undefined {
  return value.startsWith(PROPERTY_PREFIX) ? value.slice(PROPERTY_PREFIX.length) : undefined;
}

/** Whether a detected property is the project's own: only those count to the limit. */
function isOwn(choices: PropertyChoices, name: string): boolean {
  return choices.detected.some((property) => property.name === name && property.source === "user");
}

/** The link of a notice: its own action, else the trace properties, where a person can stop one. */
function noticeLink({ action }: LimitNotice, settingsHref: string): PropertyBlock["link"] {
  return action ?? { href: settingsHref, label: "See trace properties" };
}

/** `a`, `a and b`, `a, b and c`. */
function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

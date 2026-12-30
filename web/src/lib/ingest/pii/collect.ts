import type { Scope, Segment } from "@/lib/ingest/pii/types";

/**
 * Collects the text of a value as segments, and writes the masked text back.
 *
 * Telemetry content is rarely plain text: a tool result is a JSON document in a string, often
 * with another JSON string inside. A string that is JSON is opened, and each value inside it
 * becomes a segment with its field name. Writing back replaces only the string and number tokens
 * that changed, in the original text: every other byte stays, so key order, spacing and a number
 * too large for a double are untouched, and the result is valid JSON again.
 *
 * Values that are already objects or arrays (OTLP `kvlist` and `array` values) are walked and
 * changed in place.
 */

/** JSON inside JSON inside JSON: deeper than this a string is read as plain text. */
const MAX_JSON_DEPTH = 4;
/**
 * Objects and arrays inside each other: deeper than this a value is not walked. It is replaced
 * whole with `[REDACTION_FAILED]`, as a value that could not be checked, so that a hostile or
 * broken document cannot overflow the stack and fail the batch on every delivery.
 */
export const MAX_NESTING = 64;
/** `type` and `role` values that say an object is a tool call or a tool result. */
const TOOL_KINDS = new Set([
  "tool",
  "function",
  "tool_call",
  "tool_call_response",
  "tool-call",
  "tool-result",
  "tool_use",
  "tool_result",
  "function_call",
  "function_call_output",
]);
/** Span attribute names that hold tool arguments or a tool result. */
const TOOL_ATTRIBUTE = /tool|function_call|entity\.(?:input|output)|output\.value/i;

interface Place {
  key: string | null;
  scope: Scope | null;
  topLevel: boolean;
  identity: boolean;
  title?: true;
  depth: number;
  /** Objects and arrays around the value, counted from the value the collector was given. */
  nesting: number;
  /** Maps an offset in this text to an offset in the text the collector was given. */
  origin?: (offset: number) => number;
}

type Node =
  | { kind: "text"; segment: number }
  | { kind: "json"; source: string; parts: { start: number; end: number; node: Node }[] };

export interface Collector<Owner = unknown> {
  readonly segments: Segment[];
  /** A string held by something else: `set` stores the new text. */
  text(value: string, set: (text: string) => void, options?: PlaceOptions): void;
  /** An attribute map, changed in place. `skip`: keys that are not walked. */
  map(attributes: Record<string, unknown>, options?: { skip?: ReadonlySet<string> }): void;
  /** Any JSON-like value under a field name. */
  value(value: unknown, set: (value: unknown) => void, options?: PlaceOptions): void;
  /** Whose values the following calls collect; `finish` counts per owner. */
  owner(owner: Owner): void;
  /** The masked text of one segment, and how many findings it had. */
  result(segment: number, text: string, findings: number): void;
  /** Writes every changed value back. Answers the findings per owner. */
  finish(): Map<Owner, number>;
}

export interface PlaceOptions {
  key?: string | null;
  topLevel?: boolean;
  identity?: boolean;
  /** The text is the name of a thing (`Segment.title`). */
  title?: true;
  /**
   * Give each segment the place of its text in the string that was passed (`Segment.origin`), so
   * that a finding inside JSON in JSON can be reported as a range of the outer text.
   */
  locate?: boolean;
  /** The text is the arguments of a tool call or a tool result. */
  tool?: boolean;
}

export function createCollector<Owner = unknown>(): Collector<Owner> {
  const segments: Segment[] = [];
  const results: (string | undefined)[] = [];
  const found: number[] = [];
  const owners: (Owner | undefined)[] = [];
  const writers: { node: Node; set: (text: string) => void }[] = [];
  /** The new names of an object's fields, given to it when every value is written. */
  const renamed: { object: Record<string, unknown>; names: Map<string, string> }[] = [];
  let current: Owner | undefined;

  function segment(
    text: string,
    place: Place,
    numeric: boolean,
    asKey = false,
    tooDeep = false,
  ): number {
    segments.push({
      text,
      key: place.key,
      scope: place.scope,
      topLevel: place.topLevel,
      numeric,
      identity: place.identity,
      ...(asKey ? { asKey } : {}),
      ...(place.title ? { title: place.title } : {}),
      ...(tooDeep ? { tooDeep } : {}),
      ...(place.origin ? { origin: place.origin } : {}),
    });
    owners.push(current);
    return segments.length - 1;
  }

  /** A string as a tree: plain text, or JSON with a node per string and number token. */
  function plan(text: string, place: Place): Node {
    if (!place.identity && place.depth < MAX_JSON_DEPTH && looksLikeJson(text)) {
      const tokens = scanJson(text, place.scope);
      const { origin } = place;
      if (tokens) {
        return {
          kind: "json",
          source: text,
          parts: tokens.map((token) => {
            const inner: Place = {
              key: token.kind === "key" ? null : (token.key ?? place.key),
              scope: token.scope,
              topLevel: false,
              identity: false,
              depth: place.depth + 1,
              nesting: place.nesting,
              ...(origin
                ? {
                    origin:
                      token.kind === "number"
                        ? (offset: number) => origin(token.start + offset)
                        : (offset: number) => origin(token.start + rawOffset(token.raw, offset)),
                  }
                : {}),
            };
            const node: Node =
              token.kind === "number"
                ? { kind: "text", segment: segment(token.raw, inner, true) }
                : token.kind === "key"
                  ? {
                      kind: "text",
                      segment: segment(JSON.parse(token.raw) as string, inner, false, true),
                    }
                  : plan(JSON.parse(token.raw) as string, inner);
            return { start: token.start, end: token.end, node };
          }),
        };
      }
    }
    return { kind: "text", segment: segment(text, place, false) };
  }

  function render(node: Node): { text: string; changed: boolean } {
    if (node.kind === "text") {
      const masked = results[node.segment];
      const original = segments[node.segment].text;
      return masked === undefined || masked === original
        ? { text: original, changed: false }
        : { text: masked, changed: true };
    }
    let out = "";
    let at = 0;
    let changed = false;
    /** The names each object of the text has so far: a masked name that repeats one is `…#2`. */
    const names = new Map<Scope | null, Set<string>>();
    for (const part of node.parts) {
      const inner = render(part.node);
      const key = part.node.kind === "text" ? segments[part.node.segment] : null;
      if (key?.asKey) {
        const taken = names.get(key.scope) ?? new Set<string>(key.scope?.keys);
        names.set(key.scope, taken);
        let name = inner.text;
        for (let n = 2; inner.changed && taken.has(name); n++) name = `${inner.text}#${n}`;
        taken.add(name);
        inner.text = name;
      }
      if (!inner.changed) continue;
      out += node.source.slice(at, part.start) + JSON.stringify(inner.text);
      at = part.end;
      changed = true;
    }
    return changed
      ? { text: out + node.source.slice(at), changed }
      : { text: node.source, changed };
  }

  function walk(value: unknown, set: (value: unknown) => void, place: Place): void {
    if (typeof value === "string") {
      writers.push({ node: plan(value, place), set });
      return;
    }
    if (typeof value === "number") {
      // With its field name, a number can be told from a count: a span's own attribute too.
      if (place.key === null) return;
      writers.push({ node: { kind: "text", segment: segment(String(value), place, true) }, set });
      return;
    }
    if (value && typeof value === "object" && place.nesting >= MAX_NESTING) {
      writers.push({
        node: { kind: "text", segment: segment("", place, false, false, true) },
        set,
      });
      return;
    }
    const inside = place.nesting + 1;
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        walk(
          item,
          (next) => {
            value[i] = next;
          },
          { ...place, nesting: inside },
        );
      });
      return;
    }
    if (value && typeof value === "object") {
      const object = value as Record<string, unknown>;
      const scope: Scope = {
        name: place.key,
        keys: Object.keys(object),
        tool: isToolKind(object.type) || isToolKind(object.role),
        parent: place.scope,
      };
      const names = new Map<string, string>();
      for (const key of scope.keys) {
        if (!couldBeValue(key)) continue;
        writers.push({
          node: {
            kind: "text",
            segment: segment(
              key,
              {
                key: null,
                scope,
                topLevel: false,
                identity: false,
                depth: place.depth,
                nesting: inside,
              },
              false,
              true,
            ),
          },
          set: (next) => {
            names.set(key, next);
          },
        });
      }
      renamed.push({ object, names });
      for (const key of scope.keys) {
        walk(
          object[key],
          (next) => {
            object[key] = next;
          },
          { key, scope, topLevel: false, identity: false, depth: place.depth, nesting: inside },
        );
      }
    }
  }

  return {
    segments,
    text(value, set, options = {}) {
      walk(value, set as (value: unknown) => void, placeOf(options));
    },
    map(attributes, options = {}) {
      for (const key of Object.keys(attributes)) {
        if (options.skip?.has(key)) continue;
        const scope: Scope | null = TOOL_ATTRIBUTE.test(key)
          ? { name: null, keys: [], tool: true, parent: null }
          : null;
        walk(
          attributes[key],
          (next) => {
            attributes[key] = next;
          },
          { key, scope, topLevel: true, identity: false, depth: 0, nesting: 0 },
        );
      }
    },
    value(value, set, options = {}) {
      walk(value, set, placeOf(options));
    },
    owner(owner) {
      current = owner;
    },
    result(index, text, findings) {
      results[index] = text;
      found[index] = findings;
    },
    finish() {
      for (const writer of writers) {
        const rendered = render(writer.node);
        if (rendered.changed) writer.set(rendered.text);
      }
      for (const { object, names } of renamed) if (names.size > 0) rename(object, names);
      const counts = new Map<Owner, number>();
      for (let i = 0; i < segments.length; i++) {
        const owner = owners[i];
        if (!found[i] || owner === undefined) continue;
        counts.set(owner, (counts.get(owner) ?? 0) + found[i]);
      }
      return counts;
    },
  };
}

/**
 * A field's name that can hold a value: an email or a number as the name of a field of a map.
 * Every value a rule finds by its shape has an `@` or a digit, and is not short.
 */
function couldBeValue(key: string): boolean {
  return key.length >= 6 && /[@\d]/.test(key);
}

/**
 * Gives an object its new field names, in the order its fields had. Two names that became the
 * same name (one email in two spellings) stay two fields: the second one is `…#2`.
 */
function rename(object: Record<string, unknown>, names: ReadonlyMap<string, string>): void {
  const entries = Object.entries(object);
  for (const [key] of entries) delete object[key];
  for (const [key, value] of entries) {
    const wanted = names.get(key) ?? key;
    let name = wanted;
    for (let n = 2; Object.hasOwn(object, name); n++) name = `${wanted}#${n}`;
    object[name] = value;
  }
}

function placeOf(options: PlaceOptions): Place {
  return {
    key: options.key ?? null,
    scope: options.tool ? { name: null, keys: [], tool: true, parent: null } : null,
    topLevel: options.topLevel ?? false,
    identity: options.identity ?? false,
    ...(options.title ? { title: options.title } : {}),
    depth: 0,
    nesting: 0,
    ...(options.locate ? { origin: (offset: number) => offset } : {}),
  };
}

/** Where the character at `offset` of a JSON string's value stands in its quoted, escaped form. */
function rawOffset(raw: string, offset: number): number {
  let at = 1;
  for (let seen = 0; seen < offset; seen++) {
    if (raw[at] === "\\") at += raw[at + 1] === "u" ? 6 : 2;
    else at++;
  }
  return at;
}

function isToolKind(value: unknown): boolean {
  return typeof value === "string" && TOOL_KINDS.has(value);
}

function looksLikeJson(text: string): boolean {
  const first = text.charCodeAt(firstNonSpace(text));
  // `{` or `[`
  return first === 123 || first === 91;
}

function firstNonSpace(text: string): number {
  let i = 0;
  while (i < text.length && text.charCodeAt(i) <= 32) i++;
  return i;
}

interface JsonToken {
  /** `key`: the name of a field, when it could hold a value itself. */
  kind: "string" | "number" | "key";
  start: number;
  end: number;
  raw: string;
  key: string | null;
  scope: Scope | null;
}

/**
 * The string and number values of a JSON document, with where each stands in the text. Null when
 * the text is not JSON. `JSON.parse` says whether it is; the scan below then only has to find the
 * tokens of text that is known to be valid.
 */
export function scanJson(text: string, parent: Scope | null = null): JsonToken[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object") return null;
  } catch {
    return null;
  }
  const tokens: JsonToken[] = [];
  interface Frame {
    object: boolean;
    scope: Scope | null;
    key: string | null;
    expectKey: boolean;
  }
  const stack: Frame[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const top = stack[stack.length - 1];
    if (ch === "{") {
      stack.push({
        object: true,
        scope: { name: top?.key ?? null, keys: [], tool: false, parent: top?.scope ?? parent },
        key: null,
        expectKey: true,
      });
    } else if (ch === "[") {
      stack.push({
        object: false,
        scope: top?.scope ?? parent,
        key: top?.key ?? null,
        expectKey: false,
      });
    } else if (ch === "}" || ch === "]") {
      stack.pop();
    } else if (ch === ",") {
      if (top?.object) top.expectKey = true;
    } else if (ch === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      const raw = text.slice(i, end + 1);
      if (top?.object && top.expectKey) {
        top.key = JSON.parse(raw) as string;
        top.expectKey = false;
        top.scope?.keys.push(top.key);
        if (couldBeValue(top.key)) {
          tokens.push({ kind: "key", start: i, end: end + 1, raw, key: null, scope: top.scope });
        }
      } else if (top) {
        if (top.object && top.scope && (top.key === "type" || top.key === "role")) {
          if (isToolKind(JSON.parse(raw))) top.scope.tool = true;
        }
        tokens.push({
          kind: "string",
          start: i,
          end: end + 1,
          raw,
          key: top.key,
          scope: top.scope,
        });
      }
      i = end;
    } else if (ch === "-" || (ch >= "0" && ch <= "9")) {
      let end = i + 1;
      while (end < text.length && /[0-9+\-.eE]/.test(text[end])) end++;
      if (top?.key != null) {
        tokens.push({
          kind: "number",
          start: i,
          end,
          raw: text.slice(i, end),
          key: top.key,
          scope: top.scope,
        });
      }
      i = end - 1;
    }
  }
  return tokens;
}

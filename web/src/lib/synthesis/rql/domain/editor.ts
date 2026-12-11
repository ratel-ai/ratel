import { columnProperty } from "@/lib/contracts/trace-properties";
import { isCustomAttributeKey } from "@/lib/ingest/properties/keys";
import { RQL_FUNCTIONS, RQL_TABLES, type RqlTableName, type RqlType } from "./catalog";
import { describeRqlSchema } from "./describe";
import { pairKey, type RqlCompletionUsage, usageKey } from "./usage";

/**
 * What the RQL field of the console offers as a person writes, by the place of the cursor: the
 * tables, the columns of the table in FROM, the functions with their signatures, the keywords and
 * the operators. It reads the same catalog as the compiler and `describe_rql_schema`, so it offers
 * nothing the compiler refuses. The project's trace properties are an input, not part of the
 * catalog: inside `properties['` it offers them, and inside `attributes['` the span attribute keys
 * of the project. A key that must be indexed first is marked. Pure and safe for the browser.
 */

/** The trace properties of the project, as the page read them. */
export interface RqlEditorProperties {
  indexed: readonly string[];
  detected: readonly string[];
}

export interface RqlEditorData {
  tables: {
    name: RqlTableName;
    description: string;
    columns: { name: string; type: RqlType; description: string }[];
  }[];
  functions: { name: string; signature: string; returns: string; description: string }[];
  keywords: readonly string[];
  operators: string[];
  properties: { indexed: string[]; detected: string[] };
  /** The span attribute keys of the project, the most frequent first: what `attributes['` offers. */
  attributes: string[];
}

/** One completion of the field. `type` names its icon: a table, a column, a function, a word. */
export interface RqlCompletion {
  label: string;
  type: "class" | "property" | "function" | "keyword" | "operator";
  detail?: string;
  info?: string;
  /**
   * A key that must be indexed first: `always` for a property that no query reads until it is
   * indexed, `filter` for a custom attribute that a select reads and a filter or a group-by does not.
   */
  needsIndex?: "always" | "filter";
  /** A key's edit: it replaces the quote, the key typed so far and any closing quote and bracket. */
  apply?: { from: number; to: number; insert: string };
}

/** A word, a value or a symbol of the text, outside the comments. A word is in lower case. */
interface Token {
  kind: "word" | "value" | "symbol";
  text: string;
  start: number;
}

/** The keywords of a SELECT that RQL accepts, in the order a query reads them. */
export const RQL_KEYWORDS = [
  "select",
  "distinct",
  "as",
  "from",
  "where",
  "and",
  "or",
  "not",
  "in",
  "between",
  "like",
  "ilike",
  "is",
  "null",
  "true",
  "false",
  "group by",
  "having",
  "order by",
  "asc",
  "desc",
  "nulls first",
  "nulls last",
  "limit",
] as const;
type RqlKeyword = (typeof RQL_KEYWORDS)[number];

/** The editor data of the catalog and of the project's properties. Pure. */
export function rqlEditorData(
  properties: RqlEditorProperties = { indexed: [], detected: [] },
  attributes: readonly string[] = [],
): RqlEditorData {
  return {
    tables: RQL_TABLES.map(({ name, description, columns }) => ({
      name,
      description,
      columns: columns.map(({ name, type, description }) => ({ name, type, description })),
    })),
    functions: RQL_FUNCTIONS.map(({ name, signature, returns, description }) => ({
      name,
      signature,
      returns,
      description,
    })),
    keywords: RQL_KEYWORDS,
    // The operators of the schema description: one list for the agent and the person.
    operators: describeRqlSchema().operators,
    properties: { indexed: [...properties.indexed], detected: [...properties.detected] },
    attributes: [...attributes],
  };
}

/**
 * The completions at `pos` of `text`, or null when there are none: inside a string or a comment,
 * or, unless the person asked (`explicit`), where no word is being typed and the text does not end
 * with a space, a comma, an opening parenthesis or an operator. So the list opens by itself after
 * `select `, `from `, `where `, a comma and an operator, and not right after `*` or `)`. What it
 * offers follows the place of the cursor, in the order of the catalog (`rankRqlCompletions` orders
 * it by the project's usage):
 * - after FROM: the tables;
 * - where an operand starts (after SELECT, WHERE, AND, OR, NOT, HAVING, GROUP BY, ORDER BY, ON, a
 *   comma, an opening parenthesis or a binary operator): the columns of the table in FROM, then
 *   the functions, and no operator. Before there is a table in FROM: the columns of every table,
 *   each once, with its tables in the detail. At the start of a select item, also `*`;
 * - after a whole operand (a column, a literal, a closing parenthesis): the keywords that can
 *   follow in that clause, then the operators.
 */
export function rqlCompletions(
  text: string,
  pos: number,
  explicit: boolean,
  data: Pick<RqlEditorData, "properties" | "attributes"> = DATA,
): { from: number; options: RqlCompletion[] } | null {
  const before = text.slice(0, pos);
  const key = SUBSCRIPT_KEY.exec(before);
  if (key) return keyCompletions(text, pos, key, data);
  if (insideStringOrComment(before)) return null;
  const word = /[A-Za-z_][\w]*$/.exec(before);
  if (!word && !explicit && !OPENS_BY_ITSELF.test(before)) return null;
  const from = word ? pos - word[0].length : pos;
  const tokens = tokensOf(before.slice(0, from));
  const last = tokens.at(-1);
  // The second word of GROUP BY, ORDER BY and NULLS FIRST: the list starts at the first one.
  if (last?.text === "group" || last?.text === "order")
    return { from: last.start, options: keywords(`${last.text} by`) };
  if (last?.text === "nulls")
    return { from: last.start, options: keywords("nulls first", "nulls last") };
  const table = tableOf(text);
  const options = optionsAfter(
    tokens,
    COLUMNS.get(table ?? "") ?? ALL_COLUMNS,
    FUNCTIONS_OF.get(table ?? "") ?? FUNCTIONS,
  );
  return options.length > 0 ? { from, options } : null;
}

/**
 * The completions of `rqlCompletions` in the order of a score (decision `completion-ranking`).
 * Each kind keeps its place in the list, and a property that is not indexed stays last. Inside
 * one kind, a name goes up when it holds data in the project, then by how often the saved queries
 * that name a name already in `text` name it too, then by the saved queries that name it. Equal
 * names keep the fixed start order: the order of the catalog. The same names, only reordered: the
 * typed prefix decides which ones match. Pure.
 */
export function rankRqlCompletions(
  text: string,
  found: { from: number; options: RqlCompletion[] },
  usage: RqlCompletionUsage,
): RqlCompletion[] {
  const before = text.slice(0, found.from);
  const subscript = SUBSCRIPT_KEY.exec(before)?.[1];
  const inProperty = subscript === "properties";
  // A span attribute key keeps the order of the read: the most frequent first.
  if (subscript === "attributes") return found.options;
  const table = tableOf(text) as RqlTableName | undefined;
  const word = /^[\w]*/.exec(text.slice(found.from))?.[0] ?? "";
  const present = textNames(`${before} ${text.slice(found.from + word.length)}`);
  const groups = [...new Set(found.options.map(groupOf))];
  const scored = found.options.map((option, index) => {
    const key = keyOf(option, inProperty);
    // For each name of the text, the share of its saved queries that name this one too: a name
    // that every query has (the table, `count`) adds as much to each option.
    const together = key
      ? present.reduce(
          (sum, name) =>
            sum + (usage.together[pairKey(key, name)] ?? 0) / Math.max(1, usage.uses[name] ?? 0),
          0,
        )
      : 0;
    return {
      option,
      index,
      group: groups.indexOf(groupOf(option)),
      data: hasNoData(option, inProperty, table, usage) ? 0 : 1,
      together,
      uses: key ? (usage.uses[key] ?? 0) : 0,
    };
  });
  return scored
    .sort(
      (a, b) =>
        a.group - b.group ||
        b.data - a.data ||
        b.together - a.together ||
        b.uses - a.uses ||
        a.index - b.index,
    )
    .map(({ option }) => option);
}

/** The column whose key is being typed at `pos`: inside `attributes['` or `properties['`, else null. */
export function rqlKeyColumnAt(text: string, pos: number): "attributes" | "properties" | null {
  const column = SUBSCRIPT_KEY.exec(text.slice(0, pos))?.[1];
  return column === "attributes" || column === "properties" ? column : null;
}

/** A key of a text that must be indexed first: a property, or a custom attribute that filters. */
export interface RqlKeyToIndex {
  key: string;
  as: "property" | "attribute";
}

/**
 * The keys of `text` that the compiler refuses until they are indexed, once each, in the order of
 * the text: a detected property that is not indexed, anywhere; a custom span attribute that is not
 * indexed, in WHERE, GROUP BY or HAVING, also through the alias or the position of a select item.
 * A key that is indexed, unseen or a column is not listed: its refusal, if any, says another fix.
 * It reads the tokens, not a parse, so it follows the text as the person writes. Pure.
 */
export function rqlKeysToIndex(text: string, properties: RqlEditorProperties): RqlKeyToIndex[] {
  const tokens = tokensOf(text);
  const found = new Map<string, RqlKeyToIndex>();
  const add = (key: string, as: RqlKeyToIndex["as"]) => {
    if (!found.has(`${as}:${key}`)) found.set(`${as}:${key}`, { key, as });
  };
  const scopes: KeyScope[] = [];
  let depth = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.text === "(" || token.text === ")") {
      depth += token.text === "(" ? 1 : -1;
      while ((scopes.at(-1)?.depth ?? -1) > depth) scopes.pop();
      continue;
    }
    if (token.kind === "word" && token.text === "select") {
      scopes.push({ depth, clause: "select", items: [{ keys: [] }] });
      continue;
    }
    const scope = scopes.at(-1);
    if (!scope) continue;
    const top = depth === scope.depth;
    if (top && token.kind === "word" && CLAUSES.has(token.text)) {
      scope.clause = token.text;
      continue;
    }
    const item = scope.items.at(-1);
    if (scope.clause === "select" && top && token.text === ",") {
      scope.items.push({ keys: [] });
      continue;
    }
    if (scope.clause === "select" && item && tokens[index - 1]?.text === "as") {
      item.alias = token.text;
      continue;
    }
    const read = subscriptRead(tokens, index);
    if (read) {
      index += 3;
      if (read.column === "properties") {
        const { indexed, detected } = properties;
        if (detected.includes(read.key) && !indexed.includes(read.key) && !columnProperty(read.key))
          add(read.key, "property");
      } else if (isCustomAttributeKey(read.key) && !properties.indexed.includes(read.key)) {
        if (FILTER_CLAUSES.has(scope.clause)) add(read.key, "attribute");
        else if (scope.clause === "select") item?.keys.push(read.key);
      }
      continue;
    }
    if (!FILTER_CLAUSES.has(scope.clause)) continue;
    // A select item read through its alias, or through its position in GROUP BY.
    const position =
      scope.clause === "group" &&
      /^\d+$/.test(token.text) &&
      [",", "by"].includes(tokens[index - 1]?.text ?? "")
        ? scope.items[Number(token.text) - 1]
        : undefined;
    const named =
      token.kind === "word" ? scope.items.find(({ alias }) => alias === token.text) : undefined;
    for (const key of (position ?? named)?.keys ?? []) add(key, "attribute");
  }
  return [...found.values()];
}

const DATA = rqlEditorData();
/** The end of a text after which the list opens by itself: a space, `,`, `(` or an operator. */
const OPENS_BY_ITSELF = /[\s,(=<>!+\-/]$/;
/**
 * The start of a key being typed: `properties['` or `attributes['` and what follows, to the cursor.
 * A double or a curly quote counts too: picking a key writes the single quote RQL reads.
 */
const SUBSCRIPT_KEY = /\b(properties|attributes)\s*\[\s*(['"‘’])([^'"‘’\n]*)$/;
/** The rest of a key after the cursor, then its closing quote and bracket, when written. */
const KEY_REST = /^[^'"‘’\]\s]*(?:['"‘’]\s*\]?)?/;
const PROPERTY_TO_INDEX_INFO = "To be indexed: index it in project settings to read it.";
const ATTRIBUTE_TO_INDEX_INFO = "To be indexed for where and group by. A select reads it as it is.";
const TABLES: RqlCompletion[] = DATA.tables.map(({ name, description }) => ({
  label: name,
  type: "class",
  detail: "table",
  info: description,
}));
const COLUMNS = new Map(
  DATA.tables.map(({ name, columns }) => [
    name as string,
    columns.map(
      ({ name: column, type, description }): RqlCompletion => ({
        label: column,
        type: "property",
        detail: type,
        info: description,
      }),
    ),
  ]),
);
/** Every column of every table, once: its type, then the tables that have it. */
const ALL_COLUMNS: RqlCompletion[] = [
  ...new Map(
    DATA.tables.flatMap(({ columns }) =>
      columns.map(({ name: column, type, description }): [string, RqlCompletion] => [
        column,
        {
          label: column,
          type: "property",
          detail: `${type} · ${DATA.tables
            .filter((table) => table.columns.some((other) => other.name === column))
            .map((table) => table.name)
            .join(", ")}`,
          info: description,
        },
      ]),
    ),
  ).values(),
];
/** The functions that read a column of the table by a key: `attributes['key']`, `properties['name']`. */
const SUBSCRIPT_COLUMNS: readonly string[] = ["attributes", "properties"];
const FUNCTIONS: RqlCompletion[] = DATA.functions.map(({ name, signature, description }) => ({
  label: name,
  type: "function",
  detail: signature,
  info: description,
}));
/**
 * The functions on each table: `attributes[...]` and `properties[...]` read a column, so a table
 * without that column does not offer them. Before a table in FROM, every function.
 */
const FUNCTIONS_OF = new Map(
  DATA.tables.map(({ name, columns }) => [
    name as string,
    FUNCTIONS.filter(
      ({ label }) =>
        !SUBSCRIPT_COLUMNS.includes(label) || columns.some((column) => column.name === label),
    ),
  ]),
);
const LOWER_OPERATORS = [...new Set(DATA.operators.map((operator) => operator.toLowerCase()))];
const isKeyword = (word: string): word is RqlKeyword =>
  (RQL_KEYWORDS as readonly string[]).includes(word);
/** The operators that are not keywords: the symbols, and the ones of two words (`not in`). */
const OPERATORS: RqlCompletion[] = LOWER_OPERATORS.filter((operator) => !isKeyword(operator)).map(
  (label) => ({ label, type: "operator" }),
);
/** The operators that are one keyword and stand between two operands: `and`, `or`, `like`, `in`. */
const WORD_OPERATORS = keywords(
  ...LOWER_OPERATORS.filter(isKeyword).filter((operator) => operator !== "not"),
);
/** The symbols after which an operand starts: `=`, `<`, `+`. */
const SYMBOL_OPERATORS = new Set(LOWER_OPERATORS.filter((operator) => /^\W+$/.test(operator)));
/** The words after which an operand starts. */
const OPERAND_WORDS = new Set([
  ...["select", "distinct", "where", "having", "by", "on"],
  ...["and", "or", "not", "in", "between", "like", "ilike"],
]);
const CLAUSES = new Set(["select", "from", "where", "group", "having", "order", "limit"]);
/** The clauses where a custom attribute needs its index: a filter or a group-by. */
const FILTER_CLAUSES = new Set(["where", "group", "having"]);

/** One SELECT of a text, as `rqlKeysToIndex` walks it: its clause now, and its items so far. */
interface KeyScope {
  depth: number;
  clause: string;
  /** Each select item: the custom attribute keys it reads, and its alias. */
  items: { keys: string[]; alias?: string }[];
}
const STAR: RqlCompletion = { label: "*", type: "keyword", detail: "every column" };

/** The keywords that can follow a whole operand, by the clause it is in. */
const FOLLOWING: Record<string, RqlCompletion[]> = {
  select: keywords("as", "from"),
  where: keywords("group by", "order by", "limit"),
  group: keywords("having", "order by", "limit"),
  having: keywords("order by", "limit"),
  order: keywords("asc", "desc", "nulls first", "nulls last", "limit"),
};
/** After the table in FROM no operator fits: the clauses only. */
const AFTER_TABLE = keywords("where", "group by", "order by", "limit");

/** What the place after `tokens` offers; `columns` and `functions` are the ones of the table in FROM. */
function optionsAfter(
  tokens: Token[],
  columns: RqlCompletion[],
  functions: RqlCompletion[],
): RqlCompletion[] {
  const last = tokens.at(-1);
  if (!last) return keywords("select");
  const previous = tokens.at(-2)?.text;
  const clause = tokens.findLast(({ kind, text }) => kind === "word" && CLAUSES.has(text))?.text;
  const depth = tokens.reduce(
    (open, { text }) => open + (text === "(" ? 1 : text === ")" ? -1 : 0),
    0,
  );
  // `*` is every column after SELECT, a comma or a parenthesis, and a product elsewhere.
  const star = last.text === "*" && ["select", "distinct", ",", "("].includes(previous ?? "");
  if (last.kind === "word" && last.text === "from") return TABLES;
  if (last.text === "is") return keywords("not", "null", "true", "false");
  if (last.text === "not" && previous === "is") return keywords("null", "true", "false");
  // An alias, a row count and the key of `attributes[` are the person's own.
  if (["as", "limit", "["].includes(last.text)) return [];
  if (!star && startsOperand(last)) {
    const item = clause === "select" && depth === 0;
    if (item && last.text === "select")
      return [STAR, ...keywords("distinct"), ...columns, ...functions];
    if (item && (last.text === "distinct" || last.text === ","))
      return [STAR, ...columns, ...functions];
    return [...columns, ...functions];
  }
  // After a whole operand.
  if (depth > 0) return [...WORD_OPERATORS, ...OPERATORS];
  if (clause === "from") return AFTER_TABLE;
  if (clause === "select" && (star || previous === "as")) return keywords("from");
  if (clause === "order" && (last.text === "asc" || last.text === "desc"))
    return keywords("nulls first", "nulls last", "limit");
  const following = FOLLOWING[clause ?? ""];
  return following ? [...following, ...WORD_OPERATORS, ...OPERATORS] : [];
}

/** The table in FROM, anywhere in `text`: the word after it. */
function tableOf(text: string): string | undefined {
  const tokens = tokensOf(text);
  const from = tokens.findIndex(({ kind, text: word }) => kind === "word" && word === "from");
  const table = from === -1 ? undefined : tokens[from + 1];
  return table?.kind === "word" ? table.text : undefined;
}

/** Whether an operand starts after `token`: a keyword, a comma, a parenthesis or an operator. */
function startsOperand({ kind, text }: Token): boolean {
  if (kind === "word") return OPERAND_WORDS.has(text);
  return kind === "symbol" && (text === "," || text === "(" || SYMBOL_OPERATORS.has(text));
}

/** The tokens of `text`, without its comments. */
function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(TOKEN)) {
    const [found] = match;
    if (found.startsWith("--")) continue;
    const kind = /^[A-Za-z_]/.test(found) ? "word" : /^['"\d]/.test(found) ? "value" : "symbol";
    tokens.push({ kind, text: kind === "word" ? found.toLowerCase() : found, start: match.index });
  }
  return tokens;
}

const TOKEN = /--[^\n]*|'(?:[^']|'')*'|"[^"]*"|[A-Za-z_]\w*|\d+(?:\.\d+)?|<=|>=|<>|!=|[^\s\w]/g;

/** The `attributes['key']` or `properties['name']` that starts at `tokens[index]`, or null. */
function subscriptRead(
  tokens: Token[],
  index: number,
): { column: "attributes" | "properties"; key: string } | null {
  const [name, open, key, close] = tokens.slice(index, index + 4);
  if (name?.kind !== "word" || (name.text !== "attributes" && name.text !== "properties"))
    return null;
  if (open?.text !== "[" || close?.text !== "]" || key?.kind !== "value") return null;
  if (!key.text.startsWith("'")) return null;
  return { column: name.text, key: key.text.slice(1, -1).replaceAll("''", "'") };
}

/** The completions of these keywords: only words of `RQL_KEYWORDS`. */
function keywords(...labels: RqlKeyword[]): RqlCompletion[] {
  return labels.map((label) => ({ label, type: "keyword" }));
}

/**
 * The keys at a `properties['` or `attributes['` of `text`: the indexed properties, then the detected
 * ones marked; or the span attribute keys, a custom one that is not indexed marked. Only where the
 * table in FROM has that column; before a FROM, both.
 */
function keyCompletions(
  text: string,
  pos: number,
  [, column, , typed]: RegExpExecArray,
  { properties, attributes }: Pick<RqlEditorData, "properties" | "attributes">,
): { from: number; options: RqlCompletion[] } | null {
  const table = tableOf(text);
  if (table && !COLUMNS.get(table)?.some(({ label }) => label === column)) return null;
  const from = pos - typed.length;
  const to = pos + (KEY_REST.exec(text.slice(pos))?.[0].length ?? 0);
  const apply = (label: string) => ({ from: from - 1, to, insert: `'${label}']` });
  const options: RqlCompletion[] =
    column === "properties"
      ? [
          ...properties.indexed.map((label) => ({
            label,
            type: "property" as const,
            detail: "indexed",
            apply: apply(label),
          })),
          ...properties.detected.map((label) => ({
            label,
            type: "property" as const,
            detail: "to be indexed",
            info: PROPERTY_TO_INDEX_INFO,
            needsIndex: "always" as const,
            apply: apply(label),
          })),
        ]
      : attributes.map((label) =>
          isCustomAttributeKey(label) && !properties.indexed.includes(label)
            ? {
                label,
                type: "property" as const,
                detail: "to be indexed",
                info: ATTRIBUTE_TO_INDEX_INFO,
                needsIndex: "filter" as const,
                apply: apply(label),
              }
            : { label, type: "property" as const, apply: apply(label) },
        );
  return options.length > 0 ? { from, options } : null;
}

/** The part of the list an option ranks in: its kind, and a property to index apart. */
function groupOf(option: RqlCompletion): string {
  return option.needsIndex === "always" ? `${option.type}:off` : option.type;
}

/** The usage key of an option, or null for a keyword or an operator, which keep their place. */
function keyOf(option: RqlCompletion, inProperty: boolean): string | null {
  if (inProperty) return usageKey("property", option.label);
  if (option.type === "class") return usageKey("table", option.label);
  if (option.type === "property") return usageKey("column", option.label);
  if (option.type === "function") return usageKey("function", option.label);
  return null;
}

/**
 * Whether the project's data says the option holds none: a column of a table that was read and
 * holds no value in it (before FROM: in no table read), or a property with no value. No reading
 * is no evidence.
 */
function hasNoData(
  option: RqlCompletion,
  inProperty: boolean,
  table: RqlTableName | undefined,
  { columnsWithData, propertiesWithData }: RqlCompletionUsage,
): boolean {
  if (inProperty) return propertiesWithData !== null && !propertiesWithData.includes(option.label);
  if (option.type !== "property") return false;
  const tables = table
    ? [table]
    : DATA.tables
        .filter(({ columns }) => columns.some(({ name }) => name === option.label))
        .map(({ name }) => name);
  const read = tables.filter((name) => columnsWithData[name] !== undefined);
  return read.length > 0 && read.every((name) => !columnsWithData[name]?.includes(option.label));
}

/** The usage keys a text may name: each word as a table, a column or a function, and each property key. */
function textNames(text: string): string[] {
  const names = new Set<string>();
  for (const { kind, text: word } of tokensOf(text))
    if (kind === "word" && !isKeyword(word))
      for (const as of ["table", "column", "function"] as const) names.add(usageKey(as, word));
  for (const [, name] of text.matchAll(/\bproperties\s*\[\s*'([^'\n]+)'/g))
    names.add(usageKey("property", name));
  return [...names];
}

/** Whether the end of `before` is inside a 'string' or after `--` on its line. */
function insideStringOrComment(before: string): boolean {
  let quoted = false;
  for (let index = 0; index < before.length; index += 1) {
    const char = before[index];
    if (char === "'") quoted = !quoted;
    else if (!quoted && char === "-" && before[index + 1] === "-") {
      const end = before.indexOf("\n", index);
      if (end === -1) return true;
      index = end;
    }
  }
  return quoted;
}

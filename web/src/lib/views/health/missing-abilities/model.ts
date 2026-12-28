import type { ProblemGroup } from "@/lib/readings/trace-problems/groups";
import type { MissingAbility } from "@/lib/readings/trace-signals/outcomes/refusal-reading";
import type { SessionSuggestion } from "@/lib/views/fixes/session-suggestions";

/**
 * What people ask for and the agent says it cannot do, one issue per ability:
 * the window's `unknown` tasks with `could_not_do` in doubt, grouped by the act
 * and object the refusal names (`missingAbilityOf`). None of them failed: "I
 * can't" can be the right answer, so they count as requests, never as failed
 * tasks. The rows, "Other things the agent cannot do" and the ones below the
 * minimum always add up to them.
 *
 * Two names are one ability only when they say the same: the same object, and
 * an act that means the same for it ("schedule" and "book" an inspection), or
 * the same act on the plain and one narrower object ("book rentals" and "book
 * equipment rentals"). A wrong merge is worse than a split. Pure.
 */

export const MISSING_ABILITY_KIND = "missing_ability" as const;
/** The subject of the tasks no ability could be named for. */
export const OTHER_ABILITIES = "other";

/** Acts that mean the same on the same object, under the first of them. */
const SAME_ACT: readonly (readonly string[])[] = [
  ["book", "schedule", "reserve", "arrange"],
  ["buy", "purchase"],
  ["delete", "erase"],
  ["change", "edit", "modify", "alter", "update"],
  ["authorize", "authorise"],
];
const SAME_ACT_OF = new Map(
  SAME_ACT.flatMap((acts) => acts.map((act): [string, string] => [act, acts[0] ?? act])),
);

/** One task the agent refused because it cannot do it, with the ability its reply names. */
export interface RefusedTask {
  taskId: string;
  sessionId: string;
  endedAt: Date;
  ability: MissingAbility | null;
}

export interface AbilityGroup {
  /** `book|equipment rental`, or {@link OTHER_ABILITIES}. */
  key: string;
  /** "book equipment rentals"; null for the other things. */
  name: string | null;
  /** Newest first. */
  tasks: readonly RefusedTask[];
  sessions: number;
  lastSeenAt: Date;
}

export interface AbilityGroups {
  /** Most tasks first, the other things last. */
  groups: readonly AbilityGroup[];
  /** Tasks of the abilities seen in fewer sessions than an issue needs. */
  belowMinimum: { tasks: number; abilities: number };
  /** Every task given: the sum of the groups' and the ones below the minimum. */
  tasks: number;
}

const headOf = (object: string): string => object.split(" ").at(-1) ?? object;

const pluralOf = (word: string): string =>
  /[^aeiou]y$/.test(word)
    ? word.replace(/y$/, "ies")
    : /(?:s|x|ch|sh|z)$/.test(word)
      ? `${word}es`
      : `${word}s`;

/** "book equipment rentals", or "cancel a subscription" when no reply spoke of many. */
function nameOf(act: string, object: string, plural: boolean): string {
  if (!plural) return `${act} ${/^[aeiou]/.test(object) ? "an" : "a"} ${object}`;
  const words = object.split(" ");
  return [act, ...words.slice(0, -1), pluralOf(words.at(-1) ?? "")].join(" ");
}

function groupOf(key: string, name: string | null, tasks: readonly RefusedTask[]): AbilityGroup {
  const newest = [...tasks].sort(
    (a, b) => b.endedAt.getTime() - a.endedAt.getTime() || (a.taskId < b.taskId ? -1 : 1),
  );
  return {
    key,
    name,
    tasks: newest,
    sessions: new Set(tasks.map((task) => task.sessionId)).size,
    lastSeenAt: newest[0]?.endedAt ?? new Date(0),
  };
}

/** The window's refused tasks by ability; each task is in one group or below the minimum. */
export function groupAbilities(tasks: readonly RefusedTask[], minSessions: number): AbilityGroups {
  type Named = RefusedTask & { ability: MissingAbility };
  const named = tasks.filter((task): task is Named => task.ability !== null);
  const sameAct = (ability: MissingAbility) => SAME_ACT_OF.get(ability.act) ?? ability.act;
  // The narrower objects of each act and head noun: a plain "book rentals" joins the only one there is.
  const narrower = new Map<string, Set<string>>();
  for (const { ability } of named) {
    const head = headOf(ability.object);
    if (head === ability.object) continue;
    const key = `${sameAct(ability)}|${head}`;
    narrower.set(key, (narrower.get(key) ?? new Set()).add(ability.object));
  }
  const byAbility = new Map<string, Named[]>();
  for (const task of named) {
    const plain = `${sameAct(task.ability)}|${task.ability.object}`;
    const objects = narrower.get(plain);
    const [only] = objects ?? [];
    const key = objects?.size === 1 && only ? `${sameAct(task.ability)}|${only}` : plain;
    byAbility.set(key, [...(byAbility.get(key) ?? []), task]);
  }
  const groups: AbilityGroup[] = [];
  const belowMinimum = { tasks: 0, abilities: 0 };
  const place = (group: AbilityGroup) => {
    if (group.sessions >= minSessions) groups.push(group);
    else {
      belowMinimum.tasks += group.tasks.length;
      if (group.name !== null) belowMinimum.abilities += 1;
    }
  };
  for (const [key, list] of byAbility) {
    const [act = "", object = ""] = key.split("|");
    const acts = new Map<string, number>();
    for (const { ability } of list) acts.set(ability.act, (acts.get(ability.act) ?? 0) + 1);
    const [said] = [...acts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    place(
      groupOf(
        key,
        nameOf(
          said?.[0] ?? act,
          object,
          list.some(({ ability }) => ability.plural),
        ),
        list,
      ),
    );
  }
  groups.sort((a, b) => b.tasks.length - a.tasks.length || a.key.localeCompare(b.key));
  const rest = tasks.filter((task) => task.ability === null);
  if (rest.length > 0) place(groupOf(OTHER_ABILITIES, null, rest));
  return { groups, belowMinimum, tasks: tasks.length };
}

/** A missing ability as the issue lists show it. */
export interface MissingAbilityRow {
  /** `missing_ability:<key>`; the key is a hash, so an address never carries what was asked. */
  id: string;
  kind: typeof MISSING_ABILITY_KIND;
  group: ProblemGroup;
  title: string;
  /** "book equipment rentals"; null for the other things, and where the reader may not read content. */
  ability: string | null;
  /** The ability has a name this reader may not see. */
  withheld: boolean;
  /** The tasks no ability could be named for. */
  other: boolean;
  tasks: number;
  sessions: number;
  lastSeenAt: string;
  suggestion: SessionSuggestion;
  /** Fixes lists its fix: enough sessions asked for it lately, whatever window this row is read over, no other tool covers it, and nobody archived it. */
  hasFix: boolean;
}

/** A missing ability in a few words: "No tool to schedule inspections"; its panel says it in full. */
export const shortAbilityTitle = (
  row: Pick<MissingAbilityRow, "ability" | "other" | "title">,
): string => (row.ability && !row.other ? `No tool to ${row.ability}` : row.title);

/** Whether Fixes lists a tool to build for it: only an ability with a name, which this reader may see. */
export const abilityFixable = (row: Pick<MissingAbilityRow, "ability" | "hasFix">): boolean =>
  row.ability !== null && row.hasFix;

export interface MissingAbilities {
  rows: readonly MissingAbilityRow[];
  belowMinimum: AbilityGroups["belowMinimum"];
  /** Every refused task of the window. */
  tasks: number;
  /** The replies of the newest tasks only were read, or none could be: the rest are under the other things. */
  partial: boolean;
}

/** The empty reading. */
export const NO_MISSING_ABILITIES: MissingAbilities = {
  rows: [],
  belowMinimum: { tasks: 0, abilities: 0 },
  tasks: 0,
  partial: false,
};

const OTHER_TITLE = "Other things the agent cannot do";
const WITHHELD_TITLE = "People ask for something the agent has no tool for";

function suggestionOf(name: string | null, tasks: number, windowDays: number): SessionSuggestion {
  const what = name === null ? "do what these tasks ask for" : name;
  return {
    what: `Give the agent a tool to ${what}, or tell people earlier that it cannot.`,
    steps: [
      name === null
        ? "Open the tasks and note what people ask for most."
        : `Add a tool to ${name}, and name it in the agent's instructions.`,
      "If the agent must not do it, say so where people start, with who can do it for them.",
    ],
    rule: "An agent should have a tool for what people often ask, or say early what it cannot do.",
    watch: `Requests the agent refused because it cannot do this: ${tasks.toLocaleString("en-US")} over ${windowDays} days.`,
    basis: "kind",
    ...(name === null
      ? {}
      : {
          unproven: [
            "Whether the agent should do this at all: if not, tell people early.",
            "Whether a tool of yours already does it and the agent did not find it.",
          ],
        }),
  };
}

/**
 * Whether the tool a draft found still counts as doing it. When as many
 * sessions as an issue needs were refused after the draft, it does not: the fix
 * is listed again, and its next draft asks again.
 */
export function stillCovered(
  group: Pick<AbilityGroup, "tasks">,
  coveredAt: Date | undefined,
  minSessions: number,
): boolean {
  if (!coveredAt) return false;
  const since = group.tasks.filter((task) => task.endedAt > coveredAt);
  return new Set(since.map((task) => task.sessionId)).size < minSessions;
}

/** The groups as rows. Without `mayRead`, no word of a reply is in them: only the counts. */
export function missingAbilityRows(
  grouped: AbilityGroups,
  options: {
    windowDays: number;
    mayRead: boolean;
    idOf: (key: string) => string;
    /** The sessions that count as lately, and how many make a fix; absent, the whole window does. */
    recent?: { since: Date; minSessions: number };
    /** The issues whose fix was archived, by id. */
    archived?: { has(id: string): boolean };
    /** When a draft last found that another tool may do it, by issue id; absent, no draft did. */
    coveredAt?: (id: string) => Date | undefined;
  },
): MissingAbilityRow[] {
  const { recent } = options;
  return grouped.groups.map((group) => {
    const other = group.key === OTHER_ABILITIES;
    const withheld = !other && !options.mayRead;
    const ability = withheld ? null : group.name;
    return {
      id: options.idOf(group.key),
      kind: MISSING_ABILITY_KIND,
      group: "tools",
      title: other
        ? OTHER_TITLE
        : ability === null
          ? WITHHELD_TITLE
          : `People ask to ${ability}, but the agent has no tool for it`,
      ability,
      withheld,
      other,
      tasks: group.tasks.length,
      sessions: group.sessions,
      lastSeenAt: group.lastSeenAt.toISOString(),
      suggestion: suggestionOf(ability, group.tasks.length, options.windowDays),
      hasFix:
        !options.archived?.has(options.idOf(group.key)) &&
        !(
          recent &&
          stillCovered(group, options.coveredAt?.(options.idOf(group.key)), recent.minSessions)
        ) &&
        (!recent ||
          new Set(
            group.tasks
              .filter((task) => task.endedAt >= recent.since)
              .map((task) => task.sessionId),
          ).size >= recent.minSessions),
    };
  });
}

import { clientAnalytics } from "./client-analytics";

/**
 * The browser's console hooks (ADR-0039): named moments of the console that an edition can answer.
 * The edition installs its hooks from `EditionUi.ConsoleOverlays`; the open-source edition
 * installs none, and nothing changes.
 *
 * - `before...`: the core asks. `"handled"` stops the core; `"continue"` lets it go on.
 * - `on...`: the core tells. There is no answer.
 *
 * A hook never blocks a person: no hook, an error, or no answer in one second is `"continue"`. A
 * hook is never a permission: the server keeps its own check of each limit.
 */

export type ConsoleHookAnswer = "continue" | "handled";

export type ConsoleHookOrganization = { id: string; slug: string };

export type BeforeCreateProjectInput = {
  organization: ConsoleHookOrganization;
  /** The projects that count toward the limit: not the sample project. */
  projectsInUse: number;
  /** Null: no limit. */
  projectLimit: number | null;
  /** The server refuses one more project. */
  atLimit: boolean;
};

export type BeforeOpenHistoryInput = {
  organization: ConsoleHookOrganization;
  project: { id: string };
  /** The days of history that the organization can open. */
  historyDays: number;
  /** The range the person picked, as two ISO instants: `since` is in, `until` is out. */
  range: { since: string; until: string };
};

export type AgentBudgetReachedInput = {
  organization: ConsoleHookOrganization;
  project: { id: string };
  /** The budget that is used: the organization's, or the person's across their organizations. */
  cap: "organization" | "user";
  /** When the budget resets (ISO 8601); null when unknown. */
  resetsAt: string | null;
  /** The words of the ask that the agent refused. */
  ask: string;
};

type BeforeHook<Input> = (input: Input) => ConsoleHookAnswer | Promise<ConsoleHookAnswer>;
type OnHook<Input> = (input: Input) => void | Promise<void>;

export type ConsoleHooks = {
  /** A person asks for a new project, below the limit too. */
  beforeCreateProject?: BeforeHook<BeforeCreateProjectInput>;
  /** A person picks a time range that starts before the history of the organization. */
  beforeOpenHistory?: BeforeHook<BeforeOpenHistoryInput>;
  /** The agent refused an ask of the person, because a budget is used. */
  onAgentBudgetReached?: OnHook<AgentBudgetReachedInput>;
};

export type ConsoleHookName = keyof ConsoleHooks;

export type ConsoleHookInput<Name extends ConsoleHookName> = Parameters<
  NonNullable<ConsoleHooks[Name]>
>[0];

/** How long the core waits for an answer. */
export const CONSOLE_HOOK_TIMEOUT_MS = 1_000;

let installed: ConsoleHooks | null = null;
const listeners = new Set<() => void>();

/**
 * Install the edition's hooks, in place of those installed before. Returns the function that
 * removes them; it does nothing once other hooks took their place.
 */
export function installConsoleHooks(hooks: ConsoleHooks): () => void {
  // A copy: the same object installed twice is two installs.
  const own = { ...hooks };
  replace(own);
  return () => {
    if (installed === own) replace(null);
  };
}

/**
 * Run a hook and give its answer; an `on...` hook gives `"continue"` at once. It never rejects. An
 * error, and a missing answer, go to the edition's client error report.
 */
export async function runConsoleHook<Name extends ConsoleHookName>(
  name: Name,
  input: ConsoleHookInput<Name>,
): Promise<ConsoleHookAnswer> {
  const hook = installed?.[name] as
    | ((input: ConsoleHookInput<Name>) => unknown | Promise<unknown>)
    | undefined;
  if (!hook) return "continue";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const given = hook(input);
    if (name.startsWith("on")) {
      // It has no answer, so it can take its time: only its error matters.
      void Promise.resolve(given).catch((error) => report(error, name));
      return "continue";
    }
    const answer = await Promise.race([
      given,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`The console hook ${name} gave no answer in time.`)),
          CONSOLE_HOOK_TIMEOUT_MS,
        );
      }),
    ]);
    return answer === "handled" ? "handled" : "continue";
  } catch (error) {
    report(error, name);
    return "continue";
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a hook is installed now. A component reads it through `useHasConsoleHook`. */
export function hasConsoleHook(name: ConsoleHookName): boolean {
  return installed?.[name] !== undefined;
}

/** Call `listener` when hooks are installed or removed. Returns the function that stops it. */
export function subscribeConsoleHooks(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function replace(next: ConsoleHooks | null): void {
  installed = next;
  for (const listener of [...listeners]) listener();
}

function report(error: unknown, hook: ConsoleHookName): void {
  try {
    clientAnalytics()?.captureException(error, { boundary: "console-hook", hook });
  } catch {
    // A report that fails never stops the person either.
  }
}

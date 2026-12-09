import type { DismissStore } from "./pending-dismiss";

/**
 * The dismisses of a tab that have no answer yet, in its session storage, so that the next page
 * of the tab can send them (`pending-dismiss`). Each one names its member: a page loads only its
 * own member's dismisses and drops the rest, so a dismiss never runs as someone else after a
 * sign-out and sign-in in the same tab. What is in the storage is data from outside: anything
 * that is not a dismiss is dropped.
 */

/** What Dismiss sends for a card: reject for an open proposal, skip otherwise. */
export type DismissAction = "reject" | "skip";

/** A dismiss as it is sent: it names its project, so any page of the tab can send it. */
export type DismissItem = {
  userId: string;
  projectId: string;
  cardId: string;
  action: DismissAction;
};

/** The part of `Storage` the store needs. */
export type DismissStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const DISMISS_STORAGE_KEY = "ratel:agent:pending-dismiss";

/**
 * `storage` gives the tab's storage at each use; a browser that refuses it (it throws) keeps
 * nothing, and the dismiss still goes out when its toast closes.
 */
export function dismissStore(
  storage: () => DismissStorage,
  userId: string,
): DismissStore<DismissItem> {
  const write = (items: Record<string, DismissItem>) => {
    if (Object.keys(items).length === 0) storage().removeItem(DISMISS_STORAGE_KEY);
    else storage().setItem(DISMISS_STORAGE_KEY, JSON.stringify(items));
  };
  return {
    load() {
      try {
        const raw = storage().getItem(DISMISS_STORAGE_KEY);
        if (raw === null) return {};
        const mine = parseItems(raw, userId);
        // Drop what is not this member's, or not a dismiss.
        if (JSON.stringify(mine) !== raw) write(mine);
        return mine;
      } catch {
        return {};
      }
    },
    save(items) {
      try {
        write(items);
      } catch {
        // Nothing is kept.
      }
    },
  };
}

function parseItems(raw: string, userId: string): Record<string, DismissItem> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const items: Record<string, DismissItem> = {};
  for (const [id, value] of Object.entries(parsed)) {
    const item = toItem(value);
    if (item && item.cardId === id && item.userId === userId) items[id] = item;
  }
  return items;
}

function toItem(value: unknown): DismissItem | null {
  if (!value || typeof value !== "object") return null;
  const { userId, projectId, cardId, action } = value as Record<string, unknown>;
  if (typeof userId !== "string" || typeof projectId !== "string" || typeof cardId !== "string") {
    return null;
  }
  if (action !== "reject" && action !== "skip") return null;
  return { userId, projectId, cardId, action };
}

/**
 * Dismiss with Undo, without an un-dismiss on the server: a dismissed card is hidden at once and
 * its action waits here. The surface commits it when the Undo toast closes or its time ends, and
 * flushes every waiting action when the page goes away. Undo before that drops the action, so
 * the card is back where it was. A card stays hidden once its action is sent, so a list read in
 * the meantime does not bring it back; a refused action shows it again with its error.
 *
 * A request that starts while the page unloads may never leave the browser. So each action that
 * has no answer yet is also kept in a `store` (the tab's session storage), and the page that
 * comes next, or the same page when it comes back, sends what is left (`resume`). A dismiss must
 * not run twice (the server learns from each one), so `resume` first asks whether the card is
 * still open: a card that is not open any more got its dismiss, and nothing is sent.
 */

export type DismissSnapshot = {
  /** The cards to leave out of the stack: waiting, in flight or sent. */
  hidden: readonly string[];
  /** Why a card's dismiss did not go through, by card id. */
  errors: Readonly<Record<string, string>>;
};

export type DismissSent = { ok: true } | { ok: false; error: string };

/** Where the actions without an answer are kept for the next page, by card id. */
export type DismissStore<Item> = {
  load(): Record<string, Item>;
  save(items: Record<string, Item>): void;
};

export type DismissQueue<Item> = {
  /** Hide the card now; its action waits for `commit` or `flush`. */
  add(id: string, item: Item): void;
  /** Take the dismiss back while its action still waits. */
  undo(id: string): void;
  /** Send the card's waiting action; a card with none is left alone. */
  commit(id: string): Promise<void>;
  /** Send every waiting action: the page goes away. */
  flush(): void;
  /**
   * The page is here: send what the page before left in the store, and what died while this page
   * went away, with those cards hidden. `isOpen` says whether a card still waits for the member;
   * an action whose card does not is dropped. Without it, or when it fails, the action is sent.
   */
  resume(isOpen?: (item: Item) => Promise<boolean>): Promise<void>;
  clearError(id: string): void;
  snapshot(): DismissSnapshot;
};

const SEND_FAILED = "Could not dismiss the card. Try again.";

export function createDismissQueue<Item>({
  send,
  onChange,
  onSend,
  store,
}: {
  send: (item: Item) => Promise<DismissSent>;
  onChange: (snapshot: DismissSnapshot) => void;
  /** A card's action starts to go out: Undo comes too late now. */
  onSend?: (id: string) => void;
  /** Absent: nothing is kept for the next page. */
  store?: DismissStore<Item>;
}): DismissQueue<Item> {
  const waiting = new Map<string, Item>();
  /** In flight or sent. */
  const gone = new Set<string>();
  /** Waiting or in flight: what a page that goes away now would lose. */
  const unanswered = new Map<string, Item>();
  /** Sent while the page went away, with no answer: `resume` takes them up again. */
  const stranded = new Set<string>();
  const errors = new Map<string, string>();
  /** `flush` ran: the page goes away, and a send may die with it. */
  let leaving = false;

  const snapshot = (): DismissSnapshot => ({
    hidden: [...gone, ...waiting.keys()],
    errors: Object.fromEntries(errors),
  });
  const changed = () => onChange(snapshot());
  const keep = () => store?.save(Object.fromEntries(unanswered));
  const settle = (id: string) => {
    unanswered.delete(id);
    keep();
  };

  /** Send one action. `again`: `resume` sends it, so a refusal means the first send arrived. */
  async function deliver(id: string, item: Item, again: boolean) {
    gone.add(id);
    onSend?.(id);
    const sent = await send(item).catch(() => null);
    // No answer from a page that goes away: the next page, or this one when it is back, sends it.
    if (!sent && leaving) {
      stranded.add(id);
      return;
    }
    settle(id);
    if (sent?.ok) return;
    gone.delete(id);
    if (!sent || !again) errors.set(id, sent?.error ?? SEND_FAILED);
    changed();
  }

  async function commit(id: string) {
    const item = waiting.get(id);
    if (item === undefined) return;
    waiting.delete(id);
    await deliver(id, item, false);
  }

  return {
    add(id, item) {
      errors.delete(id);
      waiting.set(id, item);
      unanswered.set(id, item);
      keep();
      changed();
    },
    undo(id) {
      if (!waiting.delete(id)) return;
      settle(id);
      changed();
    },
    commit,
    flush() {
      leaving = true;
      for (const id of [...waiting.keys()]) void commit(id);
    },
    async resume(isOpen) {
      leaving = false;
      const left = [
        ...Object.entries(store?.load() ?? {}).filter(([id]) => !unanswered.has(id)),
        ...[...stranded].flatMap((id): Array<[string, Item]> => {
          const item = unanswered.get(id);
          return item === undefined ? [] : [[id, item]];
        }),
      ];
      stranded.clear();
      if (left.length === 0) return;
      for (const [id, item] of left) {
        unanswered.set(id, item);
        gone.add(id);
      }
      changed();
      await Promise.all(
        left.map(async ([id, item]) => {
          // Not open any more: the dismiss arrived. Unknown: send it.
          const open = isOpen ? await isOpen(item).catch(() => true) : true;
          if (open) await deliver(id, item, true);
          else settle(id);
        }),
      );
    },
    clearError(id) {
      if (errors.delete(id)) changed();
    },
    snapshot,
  };
}

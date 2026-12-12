"use client";

import { type Dispatch, type SetStateAction, useState } from "react";

/**
 * State that holds only until the server reads the list again: what a person archived or put
 * back here, shown at once, and dropped when `source` (the list as the server sent it) changes.
 * The new list already says what the action did, so nothing archived or put back elsewhere on the
 * page (the Archived list's "Put back") stays hidden by an earlier click. `source` must come from
 * the server (a prop of a server component), so it changes only on a new read, never on a render.
 */
export function useUntilRead<S>(
  source: unknown,
  initial: () => S,
): [S, Dispatch<SetStateAction<S>>] {
  const [state, setState] = useState(initial);
  const [read, setRead] = useState(source);
  if (read !== source) {
    setRead(source);
    setState(initial());
  }
  return [state, setState];
}

/** What the focus of a setup card with a help card depends on. */
export type HelpFocus = {
  /** The help card shows, now and at the last look. */
  open: boolean;
  wasOpen: boolean;
  /** How many times the person took the skip of the help card back, and for how many it had the focus. */
  undone: number;
  answered: number;
  /** Nothing on the page has the focus. */
  isFree: boolean;
};

/**
 * Whether the card that shows takes the focus: the button that the person pressed is gone. The deck
 * draws the card again when it comes back to the front, so after an Undo a focus elsewhere stays.
 */
export const takesFocus = ({ open, wasOpen, undone, answered, isFree }: HelpFocus): boolean =>
  open !== wasOpen || (open && undone !== answered && isFree);

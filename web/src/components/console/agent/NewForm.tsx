"use client";

import { Button } from "@ratel/design-system/button";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";

type NewForm = { open: boolean; setOpen: (open: boolean) => void };

const NewFormContext = createContext<NewForm | null>(null);

/**
 * Whether a section's new-item form is open, shared by the page header's button and the body
 * that draws the form: the page draws the header before the body's read, so the two meet here.
 */
export function NewFormProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const value = useMemo(() => ({ open, setOpen }), [open]);
  return <NewFormContext value={value}>{children}</NewFormContext>;
}

/** The form's state: the page's, or the view's own outside a page (a test). */
export function useNewForm(): NewForm {
  const shared = useContext(NewFormContext);
  const [open, setOpen] = useState(false);
  return shared ?? { open, setOpen };
}

/** The header's button that opens the form. */
export function NewFormButton({ children }: { children: ReactNode }) {
  const { open, setOpen } = useNewForm();
  return (
    <Button onClick={() => setOpen(true)} disabled={open}>
      {children}
    </Button>
  );
}

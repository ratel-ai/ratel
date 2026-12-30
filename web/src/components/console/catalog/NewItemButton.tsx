"use client";

import { Button } from "@ratel/design-system/button";
import { Plus } from "lucide-react";
import { withQueryParams } from "@/lib/console/catalog/item-id";

/**
 * New skill, New prompt or New model in a Catalog page's header, which the page draws before its
 * list loads. It opens the list's create form through the address (`?new=1`), the way the list's
 * own button does; the list opens it once it is there. It writes as `useUrlWriter` does, from the
 * address in the browser, so it needs no router read before a click.
 */
export function NewItemButton({ noun }: { noun: "skill" | "prompt" | "model" }) {
  return (
    <Button
      variant="primary"
      onClick={() => {
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}${withQueryParams(window.location.search, {
            new: "1",
            peek: null,
            edit: null,
          })}`,
        );
      }}
    >
      <Plus aria-hidden strokeWidth={1.5} />
      New {noun}
    </Button>
  );
}

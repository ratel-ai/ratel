"use client";

import { MenuItem, MenuSeparator } from "@ratel/design-system/menu";
import { LogOut } from "lucide-react";

/** The open-source login's sign-out (ADR-0027): a POST to /logout, which goes to the sign-in. */
export function SignOutItem() {
  return (
    <>
      <MenuSeparator />
      <MenuItem
        icon={<LogOut />}
        onClick={() => {
          const form = document.createElement("form");
          form.method = "POST";
          form.action = "/logout";
          document.body.append(form);
          form.submit();
        }}
      >
        Sign out
      </MenuItem>
    </>
  );
}

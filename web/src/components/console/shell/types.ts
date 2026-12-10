import type { ReactNode } from "react";
import type { ShellNav, ShellSession, ShellSwitches } from "@/lib/console/shell-view";
import type { EditionCommandAction } from "@/lib/contracts/composition";

export type { ShellNav, ShellSession, ShellSwitches };

/** What the shell reads per request. It streams: the frame draws without it, each part when it lands. */
export type ShellData = {
  session: Promise<ShellSession>;
  switches: Promise<ShellSwitches>;
};

/** What the frame knows at once, from the edition and the request, before any read. */
export type ShellStatics = ShellNav & {
  /**
   * The edition's rail switcher, one rendering per rail width, each waiting for the session on the
   * server; the project switcher otherwise.
   */
  scopeSwitcher: { expanded: ReactNode; collapsed: ReactNode } | null;
  /** Menu items the edition adds to the account menu, rendered on the server. */
  accountMenuItems: ReactNode;
  /** Menu items the edition adds after the shortcuts, rendered on the server; none otherwise. */
  accountMenuEndItems?: ReactNode;
  /** The edition's overlays, rendered on the server and mounted once after the shell's dialogs; null otherwise. */
  overlays?: ReactNode;
  /** Command palette entries the edition adds; none otherwise. */
  commandActions?: readonly EditionCommandAction[];
  initiallyCollapsed: boolean;
  /** The edition's product name (`lib/platform/product-name`): the mobile bar's fallback title. */
  productName: string;
};

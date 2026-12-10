import type { ReactNode } from "react";
import type {
  NavItem as EditionNavItem,
  OrganizationNavItem,
  ProjectNavGroup,
} from "@/lib/composition/ports";
import type { ConsoleAccount, ConsoleOrganization, ConsoleProject } from "@/lib/console/shell-data";
import type { ThemeChoice } from "@/lib/console/theme/theme";
import type { EditionCommandAction } from "@/lib/contracts/composition";

/** Who reads, and where: the session's part of the shell. The switcher and the account wait for it. */
export type ShellSession = {
  /** The session's active organization: the shell's fallback when the route names none. */
  organizationName: string | null;
  organizationSlug: string | null;
  /** Every organization the reader belongs to; the frame shows the one `shellOrganization` picks. */
  organizations: ConsoleOrganization[];
  /** The projects of every organization the reader belongs to. */
  projects: ConsoleProject[];
  /** Null without a session. */
  account: ConsoleAccount | null;
  /** The reader's stored theme choice. */
  theme: ThemeChoice;
};

/** The rail's switches, per organization. Read after the session; the rail waits for them. */
export type ShellSwitches = {
  /** The edition's `hiddenOrganizationNav` paths, per organization slug. */
  hiddenOrganizationNav: Record<string, readonly string[]>;
  /** The organizations with `agentsPages` on: their rail shows Agents and MCP servers under Traces. */
  entityPagesOrganizations?: readonly string[];
  /** `sentimentAnalysis` (RC-357): the organizations whose projects show Sentiment analysis under Traces. */
  sentimentOrganizations?: readonly string[];
  /** `hallucinationDetection`: the organizations whose projects show Hallucinations under Agent health. */
  hallucinationOrganizations?: readonly string[];
  /** The organizations with `sandboxes` on: their rail shows Sandboxes. */
  sandboxOrganizations?: readonly string[];
  /** The organizations with `evals` on: their rail shows Evals. */
  evalsOrganizations?: readonly string[];
  /** The organizations with `agents` on: their rail shows the Agent tab. */
  agentOrganizations?: readonly string[];
  /** The organizations with `agentConfig` on: their rail shows Prompts and Models under Catalog. */
  agentConfigOrganizations?: readonly string[];
};

/** What the shell reads per request. It streams: the frame draws without it, each part when it lands. */
export type ShellData = {
  session: Promise<ShellSession>;
  switches: Promise<ShellSwitches>;
};

/** The edition's pages in the rail: known before anything is read. */
export type ShellNav = {
  /** Destinations the edition adds (`composition.nav`). */
  editionNav: readonly EditionNavItem[];
  /** Organization pages the edition adds (`composition.organizationNav`). */
  organizationNav: readonly OrganizationNavItem[];
  /** Project page groups the edition adds (`composition.projectNav`). */
  projectNav: readonly ProjectNavGroup[];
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

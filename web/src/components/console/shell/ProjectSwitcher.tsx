"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import { cn } from "@ratel/design-system/cn";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@ratel/design-system/menu";
import { Pending } from "@ratel/design-system/pending";
import { Building2, Check, ChevronsUpDown, FolderClosed, Plus } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { newProjectHref, organizationRoot, switchProjectHref } from "@/lib/console/navigation";
import { askForNewProject } from "@/lib/console/new-project";
import type { ConsoleOrganization, ConsoleProject } from "@/lib/console/shell-data";

const TRIGGER =
  "flex h-9 min-w-0 items-center gap-2 rounded-md px-1.5 text-left outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus";

/**
 * The top of the rail: the brand, where you are, and the way to the organization's other
 * projects. Switching project keeps the section you were reading. One organization. The project
 * picked shows at once, and the page dims while it loads.
 */
export function ProjectSwitcher({
  organizationName,
  organizationSlug,
  organization,
  projects,
  project,
  collapsed,
}: {
  organizationName: string | null;
  organizationSlug: string | null;
  /** For the edition's hook on "New project". */
  organization?: ConsoleOrganization;
  projects: readonly ConsoleProject[];
  project: ConsoleProject | undefined;
  collapsed: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [shown, show] = useOptimistic(project);
  const title = shown?.name ?? organizationName ?? "Ratel";
  const subtitle = shown ? (organizationName ?? undefined) : undefined;

  /** Goes to `href`; a project switch (`next`, or null for none) shows it in the trigger at once. */
  function go(href: string, next?: ConsoleProject | null) {
    startTransition(() => {
      if (next !== undefined) show(next ?? undefined);
      router.push(href);
    });
  }
  const label = (
    <>
      <span className="flex size-6 shrink-0 items-center justify-center">
        <BadgerMark className="h-3.5 w-auto text-brand-cream" />
      </span>
      {collapsed ? null : (
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui font-semibold text-fg">{title}</span>
          {subtitle ? (
            <span className="block truncate text-xs text-fg-subtle">{subtitle}</span>
          ) : null}
        </span>
      )}
    </>
  );
  const width = collapsed ? "w-9 justify-center px-0" : "flex-1";

  if (!organizationSlug) {
    return (
      <Link href="/" aria-label={`${title} home`} className={cn(TRIGGER, width)}>
        {label}
      </Link>
    );
  }

  const search = params.toString();
  const root = organizationRoot(organizationSlug);
  return (
    <Menu>
      <Pending when={pending} reach="scope" />
      <MenuTrigger
        aria-label={`Switch project. Current: ${title}`}
        className={cn(TRIGGER, width, "data-popup-open:bg-hover")}
      >
        {label}
        {collapsed ? null : (
          <ChevronsUpDown className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
        )}
      </MenuTrigger>
      <MenuContent className="w-64">
        <MenuGroup label={organizationName ?? undefined}>
          {projects.map((candidate) => (
            <MenuItem
              key={candidate.id}
              icon={candidate.id === shown?.id ? <Check /> : <FolderClosed />}
              onClick={() =>
                go(
                  switchProjectHref(search ? `${pathname}?${search}` : pathname, candidate.id),
                  candidate,
                )
              }
            >
              {candidate.name}
            </MenuItem>
          ))}
        </MenuGroup>
        {projects.length > 0 ? <MenuSeparator /> : null}
        <MenuItem icon={<Building2 />} onClick={() => go(root, null)}>
          All projects
        </MenuItem>
        <MenuItem
          icon={<Plus />}
          onClick={() =>
            void askForNewProject(organization, () => go(newProjectHref(organizationSlug)))
          }
        >
          New project
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

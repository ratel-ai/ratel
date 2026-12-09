"use client";

import { IconButton } from "@ratel/design-system/button";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ratel/design-system/menu";
import { Archive, MoreHorizontal, Pencil, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import type { AgentConfigStatus } from "@/lib/catalog/agent-config/domain";

export type ConfigTransition = "publish" | "archive";

/** What a status may move to: a draft or an archived item publishes, a draft or a published one archives. */
export function transitionsFrom(status: AgentConfigStatus): ConfigTransition[] {
  if (status === "draft") return ["publish", "archive"];
  if (status === "published") return ["archive"];
  return ["publish"];
}

/**
 * Publish, archive and edit for a prompt or a model, in the one menu that rows, the Panel and the
 * Catalog home share, as `SkillActions` does for a skill.
 */
export function ConfigActions({
  noun,
  name,
  status,
  onTransition,
  onEdit,
  editHref,
}: {
  noun: "prompt" | "model";
  name: string;
  status: AgentConfigStatus;
  onTransition: (transition: ConfigTransition) => void;
  onEdit?: () => void;
  editHref?: string;
}) {
  const router = useRouter();
  const transitions = transitionsFrom(status);
  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton label={`Actions for ${name}`} icon={<MoreHorizontal />} size="icon-sm" />
        }
      />
      <MenuContent align="end">
        {transitions.includes("publish") ? (
          <MenuItem icon={<Upload strokeWidth={1.5} />} onClick={() => onTransition("publish")}>
            Publish {noun}
          </MenuItem>
        ) : null}
        {transitions.includes("archive") ? (
          <MenuItem icon={<Archive strokeWidth={1.5} />} onClick={() => onTransition("archive")}>
            Archive {noun}
          </MenuItem>
        ) : null}
        {onEdit || editHref ? (
          <>
            <MenuSeparator />
            <MenuItem
              icon={<Pencil strokeWidth={1.5} />}
              onClick={() => (onEdit ? onEdit() : editHref ? router.push(editHref) : undefined)}
            >
              Edit {noun}…
            </MenuItem>
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

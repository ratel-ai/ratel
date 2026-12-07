"use client";

import { Button } from "@ratel/design-system/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ratel/design-system/menu";
import { BookOpen, Cpu, MessageSquareText, Plus } from "lucide-react";
import { useRouter } from "next/navigation";

/** The Catalog home's one "New" button: a skill, a prompt or a model, each made on its own page. */
export function NewCatalogItemMenu({ root }: { root: string }) {
  const router = useRouter();
  return (
    <Menu>
      <MenuTrigger render={<Button variant="secondary" />}>
        <Plus aria-hidden strokeWidth={1.5} />
        New
      </MenuTrigger>
      <MenuContent align="end">
        <MenuItem
          icon={<BookOpen strokeWidth={1.5} />}
          onClick={() => router.push(`${root}/catalogs/skills?new=1`)}
        >
          Skill
        </MenuItem>
        <MenuItem
          icon={<MessageSquareText strokeWidth={1.5} />}
          onClick={() => router.push(`${root}/catalogs/prompts?new=1`)}
        >
          Prompt
        </MenuItem>
        <MenuItem
          icon={<Cpu strokeWidth={1.5} />}
          onClick={() => router.push(`${root}/catalogs/models?new=1`)}
        >
          Model
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

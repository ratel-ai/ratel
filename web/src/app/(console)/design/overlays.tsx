"use client";

import { Button } from "@ratel/design-system/button";
import {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTrigger,
} from "@ratel/design-system/dialog";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@ratel/design-system/menu";
import { ChevronDown, Copy, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { GallerySection, Specimen, State } from "./specimen";

/** What floats over the page: menus and dialogs. */
export function OverlaysGallery() {
  return (
    <GallerySection id="overlays" title="Menus and dialogs">
      <Menus />
      <Dialogs />
    </GallerySection>
  );
}

function Menus() {
  const [density, setDensity] = useState("comfortable");
  return (
    <Specimen name="Menu">
      <State label="actions">
        <Menu>
          <MenuTrigger
            render={
              <Button variant="secondary">
                Actions <ChevronDown />
              </Button>
            }
          />
          <MenuContent>
            <MenuGroup>
              <MenuItem icon={<Pencil />} shortcut="E">
                Rename
              </MenuItem>
              <MenuItem icon={<Copy />} shortcut="⌘D">
                Duplicate
              </MenuItem>
            </MenuGroup>
            <MenuSeparator />
            <MenuItem icon={<Trash2 />} tone="danger">
              Delete
            </MenuItem>
          </MenuContent>
        </Menu>
      </State>
      <State label="radio">
        <Menu>
          <MenuTrigger render={<Button variant="ghost">Density</Button>} />
          <MenuContent>
            <MenuRadioGroup value={density} onValueChange={setDensity}>
              <MenuRadioItem value="comfortable">Comfortable</MenuRadioItem>
              <MenuRadioItem value="compact">Compact</MenuRadioItem>
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
      </State>
    </Specimen>
  );
}

function Dialogs() {
  const [confirming, setConfirming] = useState(false);
  return (
    <Specimen name="Dialog">
      <State label="form">
        <Dialog>
          <DialogTrigger render={<Button variant="secondary">Open dialog</Button>} />
          <DialogContent
            title="Rename project"
            description="The name shows in the sidebar and in shared links."
            footer={
              <>
                <DialogClose render={<Button variant="ghost">Cancel</Button>} />
                <DialogClose render={<Button variant="primary">Save</Button>} />
              </>
            }
          >
            <p className="text-sm text-fg-muted">The dialog body goes here.</p>
          </DialogContent>
        </Dialog>
      </State>
      <State label="ConfirmDialog">
        <Button variant="danger" onClick={() => setConfirming(true)}>
          Delete project
        </Button>
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title="Delete Site Copilot?"
          description="This deletes its traces and readings. It cannot be undone."
          confirmLabel="Delete"
          onConfirm={() => setConfirming(false)}
        />
      </State>
    </Specimen>
  );
}

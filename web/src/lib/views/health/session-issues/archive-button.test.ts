import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { ArchiveButton } from "@/components/console/archive/ArchiveButton";
import { render } from "@/lib/views/tasks/test-support";

/**
 * The archive icon button (`sessionIssues`): the archive box with no text, named "Archive" for a
 * screen reader and in its tooltip, and a lid that moves only where motion is allowed.
 */

test("Archive is an icon button named Archive, with the archive box and no text", () => {
  // A data attribute is not in the props' type; JSX takes it, and so does a spread.
  const marker = { "data-issue-archive": "" };
  const html = render(createElement(ArchiveButton, { ...marker, onClick: () => {} }));
  assert.match(html, /aria-label="Archive"/);
  assert.match(html, /data-issue-archive=""/);
  assert.match(html, /data-archive-icon=""/);
  assert.match(html, /group\/archive/);
  const text = html.replace(/<[^>]+>/g, "").trim();
  assert.equal(text, "", "the button shows the icon only; its name is the label and the tooltip");
});

test("the lid moves on hover, focus and press only where motion is allowed", () => {
  const html = render(createElement(ArchiveButton, { onClick: () => {} }));
  const lid = /<rect[^>]*data-archive-lid=""[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(lid, "the lid is its own shape");
  const classes = /class="([^"]*)"/.exec(lid)?.[1]?.split(/\s+/) ?? [];
  const moves = classes.filter(
    (one) => /translate|rotate/.test(one) && !one.startsWith("transition"),
  );
  assert.ok(moves.length > 0);
  for (const one of moves) assert.ok(one.startsWith("motion-safe:"), one);
  for (const state of [
    "group-hover/archive",
    "group-focus-visible/archive",
    "group-active/archive",
  ]) {
    assert.ok(
      moves.some((one) => one.includes(state)),
      state,
    );
  }
});

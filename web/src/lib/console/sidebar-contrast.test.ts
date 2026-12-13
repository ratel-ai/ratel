import assert from "node:assert/strict";
import { test } from "node:test";
import { SECTION_LABEL_CLASS_NAME } from "@/components/console/shell/SidebarParts";

// `fg-faint` is 4.47:1 on the light rail (#6b6f6c on #eff0ef), under AA; `fg-subtle` is 5.95:1.
test("a sidebar section heading wears fg-subtle", () => {
  assert.match(SECTION_LABEL_CLASS_NAME, /\btext-fg-subtle\b/);
  assert.doesNotMatch(SECTION_LABEL_CLASS_NAME, /text-fg-faint/);
});

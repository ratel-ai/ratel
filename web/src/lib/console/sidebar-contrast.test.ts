import assert from "node:assert/strict";
import { test } from "node:test";
import { sectionLabelClassName } from "@/components/console/shell/SidebarParts";

// `fg-faint` is 4.47:1 on the light rail (#6b6f6c on #eff0ef), under AA; `fg-subtle` is 5.95:1.
test("a sidebar section heading wears fg-subtle with the flag off and on", () => {
  for (const revamp of [false, true]) {
    assert.match(sectionLabelClassName(revamp), /\btext-fg-subtle\b/);
    assert.doesNotMatch(sectionLabelClassName(revamp), /text-fg-faint/);
  }
});

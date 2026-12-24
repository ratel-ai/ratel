import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TimeRangePicker } from "../src/components/time-range-picker";

/** RTL-25: the closed picker is a button with a clock, the range and its time zone. */

test("the button names the range and its time zone, with the instants on hover", () => {
  const html = renderToStaticMarkup(
    createElement(TimeRangePicker, {
      label: "Last 6 hours",
      detail: "2026-12-10 09:47 to 2026-12-10 15:47 UTC",
      from: "now-6h",
      to: "now",
      quickRanges: [{ key: "6h", label: "Last 6 hours" }],
      selectedKey: "6h",
      onQuickRange: () => {},
      onApply: () => null,
    }),
  );
  assert.match(html, /aria-label="Time range: Last 6 hours, UTC"/);
  assert.match(html, /title="2026-12-10 09:47 to 2026-12-10 15:47 UTC"/);
  assert.match(html, /data-time-range-picker/);
  assert.match(html, />Last 6 hours<\/span><span[^>]*>UTC<\/span>/);
});

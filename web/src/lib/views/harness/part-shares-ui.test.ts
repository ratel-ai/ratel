import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { PartShares } from "@/components/console/harness/PartShares";
import type { ChangeView, SharesView } from "@/lib/views/harness/shares-view";
import { render, visibleText } from "@/lib/views/tasks/test-support";

const change = (points: number, low: number, high: number): ChangeView => ({
  text: `${points} points`,
  interval: `${low} to ${high}`,
  proven: low > 0 || high < 0,
  points,
  low,
  high,
});
const SHARES: SharesView = {
  result: {
    before: "47%",
    after: "77%",
    summary: "Overall score 47% to 77%: prompt +26 points, playbook +4 points",
    gain: change(30, 17, 42),
    parts: [
      {
        part: "prompt",
        title: "System prompt",
        href: "/p",
        share: change(26, 15, 37),
        onTop: { ...change(19, 8, 30), label: "With the new playbook in place" },
      },
      {
        part: "playbook",
        title: "Playbook",
        href: "/b",
        share: change(4, -2, 11),
        onTop: { ...change(-2, -7, 3), label: "With the new prompt in place" },
      },
    ],
    versions: [{ name: "Both", rate: "77%", count: "46 of 60" }],
    about: "SHAP values on 60 test cases.",
    stale: null,
  },
  gains: [],
  next: null,
  running: null,
  problem: null,
  canMeasure: true,
  limit: "",
};

test("the shares have the overall score, the share of each part and what it adds on top", () => {
  const show = (shares: SharesView) =>
    visibleText(render(createElement(PartShares, { shares, start: "THE BUTTON" })));
  const text = show(SHARES);
  assert.match(text, /THE BUTTON.*47%.*77%.*30 points.*17 to 42/);
  assert.match(
    text,
    /System prompt.*26 points.*15 to 37.*With the new playbook in place.*19 points/,
  );
  assert.match(text, /Playbook 4 points -2 to 11 The test cannot tell this from 0\./);
  assert.match(text, /With the new prompt in place -2 points -7 to 3 The test cannot tell/);
  assert.doesNotMatch(show({ ...SHARES, canMeasure: false }), /THE BUTTON/);
  // Nothing improved yet: there is nothing to say.
  assert.equal(show({ ...SHARES, result: null, canMeasure: false }), "");
});

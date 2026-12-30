import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HealingSwitch } from "@/components/console/harness/HealingSwitch";
import { ruleWarning } from "./rule-rates";

const STRICT = { id: "s", name: "Strict", href: "/s", scored: 60, passRate: 0.5, isLow: true };

function markup(isLow: boolean, replyOnly: string[]) {
  const props: ComponentProps<typeof HealingSwitch> = {
    projectId: "p",
    part: "prompt",
    settings: {
      parts: { prompt: true, playbook: false },
      budget: { limitUsd: 25, scoringUsd: 1, trainingUsd: 0, leftUsd: 24 },
      blocked: { prompt: null, playbook: null },
      rulesHref: "/scorers",
      replyOnly,
      ruleWarning: ruleWarning({ rates: isLow ? [STRICT] : [], since: null }),
    },
    status: { tone: "neutral", text: "Status" },
    canChange: true,
  };
  return renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: {} as never },
      createElement(HealingSwitch, props),
    ),
  );
}

test("the line about low rules comes last, also after the reply-only box, so its margins take back its height", () => {
  for (const replyOnly of [[], ["Polite"]]) {
    const html = markup(true, replyOnly);
    assert.equal(html.includes("These rules read only the reply"), replyOnly.length > 0);
    assert.match(
      html,
      /<button[^>]*data-low-rules=""[^>]*>1 rule passes less than 80%[^<]*<\/button><\/div>$/,
    );
    assert.doesNotMatch(markup(false, replyOnly), /data-low-rules/);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FeatureOff, TURN_ON } from "@/components/console/shell/FeatureOff";
import { OSS_OPT_IN } from "@/lib/contracts/feature-flags";

test("each opt-in feature's page names the flag to set and what it needs, not a 404", () => {
  const variable = {
    agents: "FF_AGENTS=1",
    evals: "FF_EVALS=1",
    githubRepositories: "FF_GITHUB_REPOSITORIES=1",
  } as const;
  for (const flag of OSS_OPT_IN) {
    assert.ok(TURN_ON[flag], flag);
    const html = renderToStaticMarkup(createElement(FeatureOff, { flag }));
    assert.match(html, /Off on this install/, flag);
    assert.ok(html.includes(`Set ${variable[flag as keyof typeof variable]}`), flag);
  }
  assert.match(
    renderToStaticMarkup(createElement(FeatureOff, { flag: "agents" })),
    /ANTHROPIC_API_KEY/,
  );
  assert.match(
    renderToStaticMarkup(createElement(FeatureOff, { flag: "evals" })),
    /RATEL_CLOUD_API_KEY/,
  );
  assert.match(
    renderToStaticMarkup(createElement(FeatureOff, { flag: "githubRepositories" })),
    /GITHUB_APP_ID/,
  );
});

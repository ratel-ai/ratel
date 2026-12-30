import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { HarnessHome } from "@/components/console/harness/HarnessHome";
import { stepsOf } from "@/components/console/harness/map-layout";
import { PartShare, PartShares } from "@/components/console/harness/PartShares";
import { LearnedPartView, PartView } from "@/components/console/harness/PartView";
import {
  type AgentMap as AgentMapModel,
  type MapPart,
  PART_IDS,
  PART_TITLES,
  type PartId,
  type Suggestion,
} from "@/lib/views/harness/map-model";
import type { ChangeView, SharesView } from "@/lib/views/harness/shares-view";
import { render, visibleText } from "@/lib/views/tasks/test-support";

const suggestion = (id: string, over: Partial<Suggestion> = {}): Suggestion => ({
  id,
  source: "fix",
  title: `Do ${id}`,
  text: "Seen in 14 tasks.",
  href: `/fixes/${id}`,
  runId: null,
  candidateId: null,
  ...over,
});

function mapOf(
  parts: Partial<Record<PartId, Partial<MapPart>>> = {},
  over: Partial<AgentMapModel> = {},
): AgentMapModel {
  return {
    hasTraces: true,
    user: "49 tasks in 7 days",
    answer: "No scorer has a result",
    parts: PART_IDS.map((id) => ({
      id,
      title: PART_TITLES[id],
      href: `/harness/parts/${id}`,
      name: null,
      fact: `fact of ${id}`,
      known: true,
      facts: [{ label: "Seen", value: `value of ${id}` }],
      suggestions: [],
      work: null,
      blocked: null,
      ...parts[id],
    })),
    ready: null,
    fixesComplete: true,
    ...over,
  };
}

const adviceOf = (part: "prompt" | "playbook") => ({
  part,
  title: PART_TITLES[part],
  href: `/advice/${part}`,
  tone: "neutral" as const,
  label: "No run yet",
  reason: `No run has improved the ${part} yet.`,
});
const ADVICE = {
  parts: { prompt: adviceOf("prompt"), playbook: adviceOf("playbook") },
  maxCostUsd: 4.26,
  cost: "",
};
const home = (map: AgentMapModel) => render(createElement(HarnessHome, { map, advice: ADVICE }));

test("each part is a link with its fact, and its name includes its suggestions", () => {
  const html = home(
    mapOf({
      tools: { suggestions: ["a", "b", "c"].map((id) => suggestion(id)) },
      calls: { suggestions: [suggestion("d")] },
    }),
  );
  const links = [...html.matchAll(/<a [^>]*href="\/harness\/parts\/(\w+)"[^>]*>(.*?)<\/a>/g)];
  assert.deepEqual(
    links.map(([, id]) => id),
    ["prompt", "playbook", "skills", "llm", "tools", "calls"],
  );
  assert.match(html, /data-count="3"/);
  assert.match(html, /, 3 suggestions/);
  assert.match(html, /, 1 suggestion</);
  const text = visibleText(html);
  for (const id of PART_IDS) assert.match(text, new RegExp(`fact of ${id}`));
  assert.match(
    text,
    /System prompt No run yet No run has improved the prompt yet\. Playbook No run yet No run has improved the playbook yet\. The agent answers of a run cost about \$4\.26/,
  );
  assert.doesNotMatch(text, /No suggestions/);
});

test("the message is the newest ready result and opens it", () => {
  const ready = suggestion("r", { title: "New prompt is ready", href: "/harness/run-1" });
  const html = home(mapOf({ prompt: { suggestions: [ready] } }, { ready }));
  assert.match(html, /<a [^>]*data-ready=""[^>]*href="\/harness\/run-1"/);
  assert.match(visibleText(html), /New prompt is ready/);
});

test("no traces, no suggestions and unread fixes each have their own text", () => {
  const none = visibleText(home(mapOf({}, { hasTraces: false })));
  assert.match(none, /No traces in the last 30 days/);
  assert.match(none, /No suggestions yet\. They come from your traces/);
  assert.match(visibleText(home(mapOf())), /No suggestions now\. A run can find a better prompt/);
  assert.match(
    visibleText(home(mapOf({}, { fixesComplete: false }))),
    /Some fixes could not be read/,
  );
});

test("a part that a run trains shows how far it is", () => {
  const work = { label: "Learning", text: "30 of at most 120 answers", share: 0.25, href: "/r" };
  const html = home(mapOf({ prompt: { work } }));
  assert.match(visibleText(html), /Learning: 30 of at most 120 answers/);
  assert.match(html, /width:25%/);
});

test("the steps of a run skip the parts that the traces do not show", () => {
  assert.deepEqual(
    stepsOf(mapOf()).map(({ text }) => text),
    [
      "The user asks",
      "The system prompt, playbook and skills give the instructions",
      "The model sees which tools it can use",
      "It calls a tool",
      "It reads the result, and repeats if needed",
      "It answers the user",
    ],
  );
  const missing = { known: false };
  assert.deepEqual(
    stepsOf(mapOf({ playbook: missing, skills: missing, tools: missing, calls: missing })).map(
      ({ text }) => text,
    ),
    ["The user asks", "The system prompt gives the instructions", "It answers the user"],
  );
});

test("before a light runs, and with reduced motion, the whole run is written and nothing is lit", () => {
  const html = home(mapOf());
  assert.doesNotMatch(html, /data-lit/);
  assert.match(visibleText(html), /The user asks\. .*It answers the user\./);
  // Each animation and transition of the map is inside the media query that asks for motion.
  const css = readFileSync(
    new URL("../../../components/console/harness/harness-map.css", import.meta.url),
    "utf8",
  );
  const [still = "", moving = ""] = css.split("@media (prefers-reduced-motion: no-preference)");
  assert.doesNotMatch(still, /animation|transition/);
  assert.match(moving, /animation/);
});

test("an open part shows its facts and its fixes, or says that there are none", () => {
  const view = (part: Partial<MapPart>) => {
    const found = mapOf({ tools: part }).parts.find(({ id }) => id === "tools");
    assert.ok(found);
    return render(createElement(PartView, { part: found, fixesComplete: true }));
  };
  const html = view({ suggestions: [suggestion("a")] });
  assert.match(visibleText(html), /Seen value of tools/);
  assert.match(visibleText(html), /Do a .*Seen in 14 tasks/);
  assert.match(html, /href="\/fixes\/a"/);
  assert.match(visibleText(view({})), /No suggestions for this part now/);
});

const learned = { advice: adviceOf("prompt"), otherHref: "/harness/parts/playbook" };

test("a prompt that no run can rewrite says so and leads to the playbook", () => {
  const blocked = "Ratel cannot rewrite the prompt: your traces do not show the prompt.";
  const [part] = mapOf({ prompt: { blocked } }).parts;
  assert.ok(part);
  const html = render(
    createElement(LearnedPartView, {
      ...learned,
      part,
      runId: null,
      noRun: "No run has improved the prompt yet.",
      fixesComplete: true,
    }),
  );
  assert.match(visibleText(html), /Ratel cannot rewrite the prompt.*Open the playbook/);
  assert.match(html, /href="\/harness\/parts\/playbook"/);
  assert.doesNotMatch(visibleText(html), /No run has improved/);
});

test("the prompt part has what is live, its run, and only the suggestions that the run does not show", () => {
  const shown = suggestion("shown", { source: "harness", runId: "run-1" });
  const [part] = mapOf({ prompt: { suggestions: [shown, suggestion("edit")] } }).parts;
  assert.ok(part);
  const view = (runId: string | null, noRun: string | null) =>
    visibleText(
      render(
        createElement(
          LearnedPartView,
          { ...learned, part, runId, noRun, fixesComplete: true },
          "THE RUN",
        ),
      ),
    );
  const text = view("run-1", null);
  assert.match(text, /Live now: fact of prompt .*THE RUN.*1 suggestion .*Do edit/);
  assert.doesNotMatch(text, /Do shown/);
  assert.match(view(null, "The prompt was not trained."), /The prompt was not trained\./);
});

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

test("the home has the overall score, the share of each part and what it adds on top", () => {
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
  // Nothing improved yet: the home stays as it is.
  assert.equal(show({ ...SHARES, result: null, canMeasure: false }), "");

  const own = visibleText(render(createElement(PartShare, { shares: SHARES, part: "playbook" })));
  assert.match(own, /Its share of the overall score \(47% to 77%\): 4 points/);
});

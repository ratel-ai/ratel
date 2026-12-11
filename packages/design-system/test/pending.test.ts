import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { pendingMarker } from "../src/components/link-selection";
import { PageBody } from "../src/components/page-header";
import { Pending } from "../src/components/pending";
import {
  DIM_FOR_BODY,
  DIM_FOR_PAGE,
  DIM_FOR_REGION,
  DIM_FOR_SCOPE,
  DIMMING_REGION,
  PENDING_ATTRIBUTES,
  PENDING_REGION,
} from "../src/components/pending-reach";

const words = (classes: string) => classes.split(/\s+/).filter(Boolean);

test("Pending marks its reach only while the work is pending", () => {
  for (const reach of ["scope", "page", "body", "region"] as const) {
    const html = renderToStaticMarkup(createElement(Pending, { when: true, reach }));
    assert.equal(html, `<span hidden="" ${PENDING_ATTRIBUTES[reach]}=""></span>`);
    assert.equal(renderToStaticMarkup(createElement(Pending, { when: false, reach })), "");
  }
});

test("a link's marker keeps the selection marker and adds its reach when it has one", () => {
  assert.deepEqual(pendingMarker(undefined), { "data-link-pending": "" });
  assert.deepEqual(pendingMarker("page"), { "data-link-pending": "", "data-pending-page": "" });
});

/** The CSS rule Tailwind builds for one class. */
async function rule(candidate: string): Promise<string> {
  const compiler = await compile("@tailwind utilities;");
  const css = compiler.build([candidate]);
  const escaped = candidate.replace(/[^\w-]/g, (ch) => `\\${ch}`);
  const found = css.split("}").find((block) => block.includes(`.${escaped}`));
  assert.ok(found, `${candidate} generates no CSS`);
  return found;
}

const keyed = (classes: string) => words(classes).filter((c) => c.includes("pending"));

test("the page dims for a page load and for a new organization or project; the rail's links only for the latter", async () => {
  const page = await Promise.all(keyed(DIM_FOR_PAGE).map(rule));
  assert.ok(page.some((r) => r.includes(":root:has([data-pending-page])")));
  assert.ok(page.some((r) => r.includes(":root:has([data-pending-scope])")));
  const scope = await Promise.all(keyed(DIM_FOR_SCOPE).map(rule));
  assert.ok(scope.every((r) => r.includes(":root:has([data-pending-scope])")));
});

test("a page's body dims for a control in its header, and every PageBody takes it", async () => {
  for (const r of await Promise.all(keyed(DIM_FOR_BODY).map(rule))) {
    assert.ok(r.includes(":root:has([data-pending-body])"), r);
  }
  const html = renderToStaticMarkup(createElement(PageBody, null, "rows")).replaceAll("&amp;", "&");
  for (const c of words(DIM_FOR_BODY)) assert.ok(html.includes(c), `PageBody lacks ${c}`);
});

test("a region dims only for a marker inside its own group", async () => {
  assert.equal(PENDING_REGION, "group/region");
  for (const r of await Promise.all(keyed(DIM_FOR_REGION).map(rule))) {
    assert.ok(r.includes(":where(.group\\/region):has(:is([data-pending-region]))"), r);
  }
});

test("a region can dim as a whole, from a marker anywhere inside it", async () => {
  assert.ok(
    words(DIMMING_REGION).includes(PENDING_REGION),
    "it is a region for the links inside it",
  );
  for (const r of await Promise.all(keyed(DIMMING_REGION).map(rule))) {
    assert.ok(r.includes(":has(:is([data-pending-region]))"), r);
    assert.ok(!r.includes(":where(.group"), `${r} waits for an outer group`);
  }
});

test("a dim waits a moment before it shows, and goes at once when the load lands", () => {
  for (const classes of [
    DIM_FOR_PAGE,
    DIM_FOR_SCOPE,
    DIM_FOR_BODY,
    DIM_FOR_REGION,
    DIMMING_REGION,
  ]) {
    const all = words(classes);
    assert.ok(all.includes("transition-opacity"));
    const delays = all.filter((c) => c.includes("delay-"));
    assert.ok(delays.length > 0, "no delay");
    assert.ok(
      delays.every((c) => c.includes("pending")),
      "a delay outside the pending state would hold back the return too",
    );
    assert.ok(
      !all.some((c) => /pointer-events|inert|cursor-/.test(c)),
      "a pending area stays usable: a click can start another load",
    );
  }
});

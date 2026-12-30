import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { WizardHeader } from "@/components/console/sandboxes/create/WizardHeader";
import { ConsoleLocationProvider } from "@/components/console/shell/console-location";
import { renderWithRouter } from "../settings/test-support";

const header = (search?: string) => {
  const html = renderWithRouter(
    createElement(
      ConsoleLocationProvider,
      { pathname: "/project/p1/sandbox-builds/new/agent", projectId: "p1", search } as never,
      createElement(WizardHeader),
    ),
  );
  return {
    title: /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "",
    crumbs: [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([^<]*)</g)].map((one) => one.slice(1)),
  };
};

test("the wizard's header follows the query: a new sandbox, or a new eval", () => {
  assert.deepEqual(header(""), {
    title: "New sandbox",
    crumbs: [["/project/p1/sandboxes", "Sandboxes"]],
  });
  assert.deepEqual(header("?for=eval&repo=7"), {
    title: "New eval",
    crumbs: [["/project/p1/evals", "Evals"]],
  });
});

test("before the shell gives the query, the header claims neither", () => {
  const { title, crumbs } = header();
  assert.doesNotMatch(title, /New/);
  assert.deepEqual(crumbs, []);
});

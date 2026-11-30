import assert from "node:assert/strict";
import { test } from "node:test";
import {
  htmlThemeAttributes,
  parseThemeCookie,
  resolveTheme,
  serializeThemeCookie,
  THEME_COOKIE,
  THEME_SCRIPT,
} from "./theme";

test("a missing cookie is dark, the default", () => {
  assert.equal(parseThemeCookie(undefined), "dark");
  assert.equal(parseThemeCookie(null), "dark");
  assert.equal(parseThemeCookie(""), "dark");
});

test("an invalid cookie is dark", () => {
  assert.equal(parseThemeCookie("blue"), "dark");
  assert.equal(parseThemeCookie("LIGHT"), "dark");
  assert.equal(parseThemeCookie(" light"), "dark");
});

test("each stored choice reads back as itself", () => {
  assert.equal(parseThemeCookie("system"), "system");
  assert.equal(parseThemeCookie("light"), "light");
  assert.equal(parseThemeCookie("dark"), "dark");
});

test("the cookie lasts a year on every path, SameSite=Lax", () => {
  assert.equal(
    serializeThemeCookie("light"),
    `${THEME_COOKIE}=light; Path=/; Max-Age=31536000; SameSite=Lax`,
  );
  assert.equal(THEME_COOKIE, "ratel-theme");
});

test("flag off: the html gets no theme attributes, whatever the choice", () => {
  for (const choice of ["system", "light", "dark"] as const) {
    assert.deepEqual(htmlThemeAttributes(choice, false), {});
  }
});

test("flag on: light and dark are set on the server", () => {
  assert.deepEqual(htmlThemeAttributes("light", true), {
    "data-theme": "light",
    "data-theme-choice": "light",
  });
  assert.deepEqual(htmlThemeAttributes("dark", true), {
    "data-theme": "dark",
    "data-theme-choice": "dark",
  });
});

test("flag on, system: the server renders dark and the head script corrects it before paint", () => {
  assert.deepEqual(htmlThemeAttributes("system", true), {
    "data-theme": "dark",
    "data-theme-choice": "system",
  });
});

test("system follows the operating system; light and dark ignore it", () => {
  assert.equal(resolveTheme("system", true), "light");
  assert.equal(resolveTheme("system", false), "dark");
  assert.equal(resolveTheme("light", false), "light");
  assert.equal(resolveTheme("dark", true), "dark");
});

test("the head script follows prefers-color-scheme only while the choice is system", () => {
  const listeners: Array<() => void> = [];
  const media = {
    matches: true,
    addEventListener: (_: string, listener: () => void) => listeners.push(listener),
  };
  const root = { dataset: { themeChoice: "system", theme: "dark" } as Record<string, string> };
  new Function("document", "matchMedia", THEME_SCRIPT)({ documentElement: root }, () => media);
  assert.equal(root.dataset.theme, "light");

  media.matches = false;
  for (const listener of listeners) listener();
  assert.equal(root.dataset.theme, "dark");

  root.dataset.themeChoice = "light";
  root.dataset.theme = "light";
  for (const listener of listeners) listener();
  assert.equal(root.dataset.theme, "light");
});

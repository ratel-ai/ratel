import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BROWSE_PAGE_SIZE,
  type BrowsableTemplate,
  browseSearchParams,
  browseTemplates,
  MAX_BROWSE_SEARCH,
  parseBrowseQuery,
  searchedUrlQuery,
} from "@/lib/views/dashboards/templates/browse";

function template(name: string, overrides: Partial<BrowsableTemplate> = {}): BrowsableTemplate {
  return {
    name,
    description: `About ${name}.`,
    category: "Operations",
    tags: [],
    isDefault: false,
    widgets: [{ title: `${name} per day`, chart: "line" }],
    ...overrides,
  };
}

/** Twenty templates: three defaults, the rest by name, in two categories. */
const MANY = Array.from({ length: 20 }, (_, index) =>
  template(`T${String(index).padStart(2, "0")}`, {
    category: index % 2 === 0 ? "Operations" : "Cost",
    isDefault: index >= 17,
  }),
);

const names = (items: readonly BrowsableTemplate[]) => items.map(({ name }) => name);

test("the order is the defaults first, then by name, and it is stable", () => {
  const templates = [
    template("Zeta"),
    template("Cost", { isDefault: true }),
    template("alpha"),
    template("Tools", { isDefault: true }),
    template("Beta"),
  ];
  const { items } = browseTemplates(templates, {});
  assert.deepEqual(names(items), ["Cost", "Tools", "alpha", "Beta", "Zeta"]);
  assert.deepEqual(names(browseTemplates([...templates].reverse(), {}).items), names(items));
});

test("search matches the name, the description, a tag and a widget title, with no case", () => {
  const templates = [
    template("Spend", { description: "What the models COST per day." }),
    template("Tools", { tags: ["MCP"] }),
    template("Reliability", { widgets: [{ title: "Slowest traces (p95)", chart: "table" }] }),
    template("Users"),
  ];
  assert.deepEqual(names(browseTemplates(templates, { search: "cost" }).items), ["Spend"]);
  assert.deepEqual(names(browseTemplates(templates, { search: "mcp" }).items), ["Tools"]);
  assert.deepEqual(names(browseTemplates(templates, { search: "SLOWEST" }).items), ["Reliability"]);
  assert.deepEqual(names(browseTemplates(templates, { search: "  users " }).items), ["Users"]);
});

test("a search that matches nothing gives no items, a total of 0 and one page", () => {
  const result = browseTemplates(MANY, { search: "no such template" });
  assert.deepEqual(result.items, []);
  assert.equal(result.total, 0);
  assert.equal(result.page, 1);
  assert.equal(result.pageCount, 1);
});

test("the category narrows the items, and each category counts the matches of the search", () => {
  const result = browseTemplates(MANY, { category: "Cost" });
  assert.equal(result.total, 10);
  assert.ok(result.items.every(({ category }) => category === "Cost"));
  assert.deepEqual(result.categories, [
    { category: "Operations", count: 10 },
    { category: "Cost", count: 10 },
  ]);
  const searched = browseTemplates(MANY, { search: "T1", category: "Cost" });
  assert.deepEqual(searched.categories, [
    { category: "Operations", count: 5 },
    { category: "Cost", count: 5 },
  ]);
  assert.equal(searched.total, 5);
});

test("a page holds 9 templates, and the last page holds the rest", () => {
  assert.equal(BROWSE_PAGE_SIZE, 9);
  const first = browseTemplates(MANY, {});
  assert.equal(first.items.length, 9);
  assert.equal(first.pageSize, 9);
  assert.equal(first.pageCount, 3);
  assert.deepEqual(names(first.items).slice(0, 3), ["T17", "T18", "T19"]);
  const last = browseTemplates(MANY, { page: 3 });
  assert.deepEqual(names(last.items), ["T15", "T16"]);
});

test("a page out of range gives the last page, and a page below 1 gives the first", () => {
  const over = browseTemplates(MANY, { page: 99 });
  assert.equal(over.page, 3);
  assert.deepEqual(names(over.items), ["T15", "T16"]);
  assert.equal(browseTemplates(MANY, { page: 0 }).page, 1);
  assert.equal(browseTemplates(MANY, { page: -4 }).page, 1);
  const exact = browseTemplates(MANY.slice(0, 18), { page: 3 });
  assert.equal(exact.page, 2);
  assert.equal(exact.items.length, 9);
});

test("a page size of 0 or less gives every match on one page", () => {
  const all = browseTemplates(MANY, { pageSize: 0 });
  assert.equal(all.items.length, 20);
  assert.equal(all.pageCount, 1);
});

test("the URL query parses to a search, a known category, a page and a page size", () => {
  assert.deepEqual(parseBrowseQuery({}), {
    search: "",
    category: null,
    page: 1,
    pageSize: BROWSE_PAGE_SIZE,
  });
  assert.deepEqual(parseBrowseQuery({ q: " cost ", category: "Cost", page: "2", size: "18" }), {
    search: "cost",
    category: "Cost",
    page: 2,
    pageSize: 18,
  });
  assert.deepEqual(parseBrowseQuery({ q: ["a", "b"], category: "Nope", page: "x", size: "7" }), {
    search: "a",
    category: null,
    page: 1,
    pageSize: BROWSE_PAGE_SIZE,
  });
  assert.equal(parseBrowseQuery({ page: "2.5" }).page, 1);
  assert.equal(parseBrowseQuery({ q: "x".repeat(500) }).search.length, 100);
});

test("the URL query writes only what differs from the default, and round-trips", () => {
  assert.equal(browseSearchParams({ search: "", category: null, page: 1, pageSize: 9 }), "");
  const text = browseSearchParams({ search: "cost day", category: "Cost", page: 2, pageSize: 18 });
  assert.equal(text, "q=cost+day&category=Cost&page=2&size=18");
  assert.deepEqual(parseBrowseQuery(Object.fromEntries(new URLSearchParams(text))), {
    search: "cost day",
    category: "Cost",
    page: 2,
    pageSize: 18,
  });
});

test("typing gives the URL query to replace, or null when the URL already has that search", () => {
  assert.equal(searchedUrlQuery("?q=cost", " cost "), null);
  assert.equal(searchedUrlQuery("", ""), null);
  assert.equal(
    searchedUrlQuery("?category=Cost&page=2&size=18&template=tools", "p95"),
    "q=p95&category=Cost&size=18&template=tools",
  );
  assert.equal(searchedUrlQuery("?q=cost&page=2", ""), "");
});

test("a search longer than the limit is cut, so the URL it writes reads back the same", () => {
  const long = "x".repeat(MAX_BROWSE_SEARCH + 50);
  const first = searchedUrlQuery("", long);
  assert.equal(first, `q=${"x".repeat(MAX_BROWSE_SEARCH)}`);
  assert.equal(searchedUrlQuery(`?${first}`, long), null);
});

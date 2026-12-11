import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dimensionOfValue,
  dimensionValue,
  indexNotice,
  NO_PROPERTIES,
  type PropertyChoices,
  propertyBlock,
  propertyOfValue,
  propertyOptions,
  propertySettingsHref,
  stoppedPropertyFix,
} from "./properties";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const CHOICES: PropertyChoices = {
  indexed: [{ name: "plan", values: [{ value: "pro", count: 3 }] }],
  detected: [
    { name: "tenant id", source: "user" },
    { name: "release", source: "standard" },
  ],
  notice: null,
};
/** No room for one more: the edition's notice, with its action. */
const FULL: PropertyChoices = {
  ...CHOICES,
  notice: { message: "The limit is 20.", action: { label: "Ask for more", href: "/ask" } },
};

test("an indexed property can be picked; a detected one says it must be indexed, with the link to it", () => {
  assert.equal(propertyBlock(PROJECT, CHOICES, "plan"), null);
  const block = propertyBlock(PROJECT, CHOICES, "tenant id");
  assert.match(block?.message ?? "", /must|not indexed/);
  assert.match(block?.message ?? "", /must be indexed first/);
  assert.deepEqual(block?.link, {
    href: `/project/${PROJECT}/settings?property=tenant%20id#trace-properties`,
    label: "Index it in project settings",
  });
  assert.equal(block?.link.href, propertySettingsHref(PROJECT, "tenant id"));
});

test("at the limit a property of the project's own gives the edition's notice, with its action", () => {
  assert.deepEqual(propertyBlock(PROJECT, FULL, "tenant id"), {
    name: "tenant id",
    message: "tenant id must be indexed first to filter and group by it. The limit is 20.",
    link: { href: "/ask", label: "Ask for more" },
  });
  // A standard property does not count to the limit.
  assert.deepEqual(
    propertyBlock(PROJECT, FULL, "release"),
    propertyBlock(PROJECT, CHOICES, "release"),
  );
  // A notice with no action links to the properties, where one can be stopped.
  const noAction = { ...FULL, notice: { message: "The limit is 20.", action: null } };
  assert.deepEqual(propertyBlock(PROJECT, noAction, "tenant id")?.link, {
    href: propertySettingsHref(PROJECT, "tenant id"),
    label: "See trace properties",
  });
});

test("a widget on a stopped property gives the notice at the limit, and the way back below it", () => {
  assert.deepEqual(stoppedPropertyFix(PROJECT, CHOICES, "tenant id"), {
    message: "Index it again to see them.",
    link: {
      href: propertySettingsHref(PROJECT, "tenant id"),
      label: "Index it in project settings",
    },
  });
  assert.deepEqual(stoppedPropertyFix(PROJECT, FULL, "tenant id"), {
    message: "The limit is 20.",
    link: { href: "/ask", label: "Ask for more" },
  });
});

test("a dropdown value names a built-in field or a property, and reads back", () => {
  for (const dimension of ["model", { property: "plan" }, { property: "property:x" }] as const) {
    assert.deepEqual(dimensionOfValue(dimensionValue(dimension)), dimension);
  }
  assert.equal(propertyOfValue(dimensionValue({ property: "plan" })), "plan");
  assert.equal(propertyOfValue("model"), undefined);
});

test("the options list the indexed properties, then the detected ones off, under one heading", () => {
  assert.deepEqual(propertyOptions(CHOICES, ["property:release"]), [
    { value: "property:plan", label: "plan", group: "Trace properties" },
    {
      value: "property:tenant id",
      label: "tenant id",
      group: "Trace properties",
      muted: true,
      detail: "not indexed",
    },
  ]);
  assert.deepEqual(propertyOptions(NO_PROPERTIES), []);
});

test("the note under the RQL field: the keys to index, and the link to the trace properties", () => {
  assert.equal(indexNotice(PROJECT, CHOICES, []), null);
  assert.deepEqual(indexNotice(PROJECT, CHOICES, [{ key: "release", as: "property" }]), {
    keys: ["release"],
    message: "release must be indexed before this query can run.",
    link: { href: propertySettingsHref(PROJECT, "release"), label: "Index it in project settings" },
  });
  assert.deepEqual(
    indexNotice(PROJECT, CHOICES, [
      { key: "release", as: "property" },
      { key: "customer_tier", as: "attribute" },
    ]),
    {
      keys: ["release", "customer_tier"],
      message: "release and customer_tier must be indexed before this query can run.",
      link: {
        href: `/project/${PROJECT}/settings#trace-properties`,
        label: "Index them in project settings",
      },
    },
  );
});

test("the note at the limit: a key of the project's own gives the edition's notice", () => {
  // A custom attribute is a key of the project's own, as a detected user property is.
  for (const key of [
    { key: "customer_tier", as: "attribute" as const },
    { key: "tenant id", as: "property" as const },
  ])
    assert.deepEqual(indexNotice(PROJECT, FULL, [{ key: "release", as: "property" }, key]), {
      keys: ["release", key.key],
      message: `release and ${key.key} must be indexed before this query can run. The limit is 20.`,
      link: { href: "/ask", label: "Ask for more" },
    });
  // A notice with no action is said too, with the link to the properties.
  const noAction = { ...FULL, notice: { message: "The limit is 20.", action: null } };
  const note = indexNotice(PROJECT, noAction, [{ key: "customer_tier", as: "attribute" }]);
  assert.match(note?.message ?? "", /The limit is 20\.$/);
  assert.equal(note?.link.label, "See trace properties");
  // A standard property only: no limit applies.
  assert.equal(
    indexNotice(PROJECT, FULL, [{ key: "release", as: "property" }])?.link.label,
    "Index it in project settings",
  );
});

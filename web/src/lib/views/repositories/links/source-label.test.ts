import assert from "node:assert/strict";
import { test } from "node:test";
import { commitSourceLabel } from "./source-label";

test("each source shows how the commit was found, with what named it and the confidence", () => {
  assert.equal(
    commitSourceLabel({ source: "attribute", confidence: 1, ref: null }),
    "from the trace's attribute",
  );
  assert.equal(
    commitSourceLabel({ source: "attribute", confidence: 0.95, ref: "service.version" }),
    "from the trace's attribute service.version, 95% confident",
  );
  assert.equal(
    commitSourceLabel({ source: "release_tag", confidence: 0.85, ref: "v3.11.0-mac" }),
    "from the release tag v3.11.0-mac, 85% confident",
  );
  assert.equal(
    commitSourceLabel({ source: "deployment", confidence: 0.8, ref: null }),
    "from a GitHub deployment, 80% confident",
  );
  assert.equal(
    commitSourceLabel({ source: "inferred", confidence: 0.4, ref: null }),
    "guessed from the time, 40% confident",
  );
  assert.equal(commitSourceLabel({ source: "manual", confidence: 1, ref: null }), "set by hand");
});

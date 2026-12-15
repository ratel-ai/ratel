import assert from "node:assert/strict";
import { test } from "node:test";
import { isOtlpLaneRow } from "@/lib/ingest/trace-events/event-types";

test("the OTLP lane is the plain-trace types on the otlp ingest source only", () => {
  assert.equal(isOtlpLaneRow({ type: "otlp_model_call", ingestSource: "otlp" }), true);
  assert.equal(isOtlpLaneRow({ type: "invoke_error", ingestSource: "otlp" }), true);
  assert.equal(
    isOtlpLaneRow({ type: "search", ingestSource: "otlp" }),
    false,
    "a runtime's search over OTLP",
  );
  assert.equal(isOtlpLaneRow({ type: "invoke_end", ingestSource: "runtime" }), false);
});

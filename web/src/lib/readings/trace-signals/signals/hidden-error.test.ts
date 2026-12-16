import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isHiddenError,
  RETRY_WITHIN,
  type RunToolCall,
  retriedAtOnce,
  runEndsOnHiddenError,
} from "./hidden-error";

/**
 * The one hidden-error rule Agent health's `hidden_error` issue and task
 * completion's `hidden_error` cause share.
 */

const ok = (toolId: string, resultError: string | null = null): RunToolCall => ({
  toolId,
  traceId: "t-1",
  at: 0,
  ok: true,
  resultError,
});
const failed = (toolId: string): RunToolCall => ({
  toolId,
  traceId: "t-1",
  at: 0,
  ok: false,
  resultError: null,
});

test("a retry is the same tool as the next call, in the same run", () => {
  assert.equal(RETRY_WITHIN, 1);
  assert.equal(retriedAtOnce([ok("save", "error"), ok("save")], 0), true);
  assert.equal(retriedAtOnce([ok("save", "error"), ok("read"), ok("save")], 0), false);
  assert.equal(retriedAtOnce([ok("save", "error"), { ...ok("save"), traceId: "t-2" }], 0), false);
  assert.equal(retriedAtOnce([ok("save", "error")], 0), false);
  assert.equal(retriedAtOnce([], 3), false);
});

test("a hidden error is an OK call with one of ingest's closed classes", () => {
  for (const cls of ["exception", "denied", "timeout", "http", "error", "failed"])
    assert.equal(isHiddenError(ok("save", cls)), true, cls);
  assert.equal(isHiddenError(ok("save")), false);
  assert.equal(isHiddenError(ok("save", "something else")), false);
  assert.equal(isHiddenError({ ok: false, resultError: "error" }), false);
});

test("a run whose last call holds an unretried hidden error ends on it", () => {
  assert.equal(runEndsOnHiddenError([ok("list"), ok("save", "denied")]), "denied");
});

test("a hidden error the agent went on past, calling other tools, is still the tool's last word", () => {
  assert.equal(runEndsOnHiddenError([ok("list"), ok("save", "error"), ok("read")]), "error");
});

test("a working retry, at once or later, clears the error", () => {
  assert.equal(runEndsOnHiddenError([ok("save", "error"), ok("save")]), null);
  assert.equal(runEndsOnHiddenError([ok("save", "error"), ok("read"), ok("save")]), null);
});

test("a retry that hides an error again is the tool's last word", () => {
  assert.equal(runEndsOnHiddenError([ok("save", "error"), ok("save", "timeout")]), "timeout");
});

test("calls with no class (ingested before result_error existed, or fine) and failed calls are never read", () => {
  assert.equal(runEndsOnHiddenError([ok("list"), ok("save"), ok("read")]), null);
  assert.equal(runEndsOnHiddenError([ok("list"), failed("save")]), null);
  assert.equal(runEndsOnHiddenError([]), null);
});

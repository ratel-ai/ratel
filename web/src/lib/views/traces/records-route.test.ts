import assert from "node:assert/strict";
import { test } from "node:test";
import { RECORDS_PAGE_SIZE, type Records, type RecordsRequest } from "./records";
import { type RecordsRouteDeps, recordsResponse } from "./records-route";

/** Who may read the records of a result, and how many one read takes. */

const READ: Records = { kind: "span", rows: [] };

function route(deps: Partial<RecordsRouteDeps> = {}) {
  const reads: { projectId: string; request: RecordsRequest }[] = [];
  return {
    reads,
    post: (body: unknown) =>
      recordsResponse(
        "asked",
        new Request("http://ratel.test", {
          method: "POST",
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
        {
          dbConfigured: () => true,
          getSession: async () => ({ userId: "u" }),
          findProject: async () => ({ projectId: "p", organizationId: "o", historyDays: null }),
          setLogContext: () => {},
          loadRecords: async (scope, request) => {
            reads.push({ projectId: scope.projectId, request });
            return READ;
          },
          ...deps,
        },
      ),
  };
}

test("a member reads the records of their project, never of the id the request names", async () => {
  const { post, reads } = route();
  const request = { kind: "span", keys: [{ traceId: "t", spanId: "s" }] };
  const response = await post(request);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, data: READ });
  assert.deepEqual(reads, [{ projectId: "p", request }]);
});

test("a stranger, and a person who is not signed in, read nothing", async () => {
  const request = { kind: "trace", ids: ["t"] };
  const stranger = route({ findProject: async () => null });
  assert.equal((await stranger.post(request)).status, 404);
  const anonymous = route({ getSession: async () => null });
  assert.equal((await anonymous.post(request)).status, 401);
  assert.deepEqual([...stranger.reads, ...anonymous.reads], []);
});

test("a request that is not one page of ids is refused before any read", async () => {
  const { post, reads } = route();
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `t${index}`);
  for (const body of [
    "not json",
    { kind: "user", ids: ["u"] },
    { kind: "trace", ids: [] },
    { kind: "trace", ids: ids(RECORDS_PAGE_SIZE + 1) },
    { kind: "trace", ids: [7] },
    { kind: "span", ids: ["s"] },
  ])
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.deepEqual(reads, []);
  assert.equal((await post({ kind: "session", ids: ids(RECORDS_PAGE_SIZE) })).status, 200);
});

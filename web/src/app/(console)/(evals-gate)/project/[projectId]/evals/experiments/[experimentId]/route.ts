import { redirectOld } from "../../../old-address";

/** The old page of a run: the run lives in its eval now. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ projectId: string; experimentId: string }> },
): Promise<Response> {
  const { projectId, experimentId } = await context.params;
  return redirectOld(projectId, { kind: "run", experimentId });
}

import { redirectOld } from "../../old-address";

/** The old "New eval" page: the dialog of the Evals page now. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  return redirectOld((await context.params).projectId, { kind: "new_eval" });
}

import { redirectOld } from "../../../../old-address";

/**
 * The old comparison page. It leads to the run page; `?against=<run>` stays, so the run page
 * compares the two runs (the link of pull request comments posted before they linked the run page).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string; experimentId: string }> },
): Promise<Response> {
  const { projectId, experimentId } = await context.params;
  const asked = new URL(request.url).searchParams.get("against") ?? undefined;
  return redirectOld(projectId, { kind: "run", experimentId, against: asked });
}

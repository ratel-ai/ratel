import { sandboxesHref } from "@/lib/views/sandboxes/paths";

/**
 * The old address of the sandbox page. A route, not a page: a page streams the console shell
 * first, so its redirect would answer 200.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  const { projectId } = await context.params;
  return Response.redirect(new URL(sandboxesHref(projectId), request.url), 307);
}

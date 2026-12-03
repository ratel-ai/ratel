import { repositoriesEnabledForProject } from "@/lib/views/repositories";
import { redirectOld } from "../../../../old-address";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The old comparison page. It leads to the run page; `?against=<run>` stays, so the run page
 * compares the two runs (the link of a pull request comment), with `githubRepositories` on.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string; experimentId: string }> },
): Promise<Response> {
  const { projectId, experimentId } = await context.params;
  const asked = new URL(request.url).searchParams.get("against") ?? undefined;
  const against = asked && (await repositoriesEnabledForProject(projectId)) ? asked : undefined;
  return redirectOld(request, projectId, { kind: "run", experimentId, against });
}

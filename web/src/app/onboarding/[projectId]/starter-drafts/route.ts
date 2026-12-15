import { onboardingDraftScope } from "@/lib/console/onboarding/flow/draft-scope";
import { draftStarters } from "@/lib/console/onboarding/flow/starter-setup";

/**
 * The starter drafts of a new project (`draftStarters`), for the onboarding flow's browser. A
 * route, not a Server Action, so the model calls never hold up the person's next actions. A JSON
 * body only: a page of another site cannot send one with the person's cookies without asking first.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
): Promise<Response> {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return Response.json({ error: "Send JSON." }, { status: 415 });
  const scope = await onboardingDraftScope((await params).projectId);
  if (typeof scope === "string") return Response.json({ error: scope }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { description?: unknown } | null;
  const description = typeof body?.description === "string" ? body.description : "";
  if (!description.trim()) return Response.json({ error: "No description." }, { status: 400 });
  const result = await draftStarters(
    { projectId: scope.project.id, actor: scope.user.externalId },
    description,
  );
  return Response.json(result);
}

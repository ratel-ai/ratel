import { redirect } from "next/navigation";
import { wizardHref } from "@/lib/console/sandboxes/create-wizard";

/** The wizard starts at its Repository step. */
export default async function NewSandboxPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  redirect(wizardHref((await params).projectId, "repository"));
}

import { cn } from "@ratel/design-system/cn";
import { GitBranch } from "lucide-react";
import { BUILD_BRANCH_WORDS } from "@/lib/views/repositories/build-branch";

/**
 * The branch Ratel reads from a linked repository. `builds`: Ratel builds an agent of it, so the
 * line says what starts a build; otherwise it says only that Ratel finds agents there.
 */
export function BuildBranchLine({
  branch,
  builds,
  className,
}: {
  branch: string;
  builds: boolean;
  className?: string;
}) {
  const name = (
    <code translate="no" className="font-mono text-fg">
      {branch}
    </code>
  );
  return (
    <p className={cn("flex items-start gap-1.5 text-ui text-fg-muted", className)}>
      <GitBranch aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" />
      {builds ? (
        <span>
          Builds {name}, {BUILD_BRANCH_WORDS.isDefault} {BUILD_BRANCH_WORDS.triggers}
        </span>
      ) : (
        <span>
          Finds agents on {name}, {BUILD_BRANCH_WORDS.isDefault}
        </span>
      )}
    </p>
  );
}

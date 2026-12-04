import { cn } from "@ratel/design-system/cn";
import { GitBranch } from "lucide-react";
import { BUILD_BRANCH_WORDS } from "@/lib/views/repositories/build-branch";

/** Which branch Ratel builds from a linked repository, and what starts a build. */
export function BuildBranchLine({ branch, className }: { branch: string; className?: string }) {
  return (
    <p className={cn("flex items-start gap-1.5 text-ui text-fg-muted", className)}>
      <GitBranch aria-hidden className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" />
      <span>
        Builds{" "}
        <code translate="no" className="font-mono text-fg">
          {branch}
        </code>
        , {BUILD_BRANCH_WORDS.isDefault} {BUILD_BRANCH_WORDS.triggers}
      </span>
    </p>
  );
}

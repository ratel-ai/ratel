import { Callout } from "@ratel/design-system/states";
import { ATTRIBUTES_DOCS } from "@/lib/console/docs-links";

/**
 * On the Overview when spans came in and none of them was read as a model call: cost, tokens and
 * intents stay empty, and without this the page does not say why.
 */
export function NoModelCallsNotice() {
  return (
    <Callout tone="warning" title="Spans arrived, but none of them is a model call">
      Cost, tokens and intents come from model call spans: spans with{" "}
      <code className="font-mono text-xs">gen_ai.operation.name</code> and{" "}
      <code className="font-mono text-xs">gen_ai.usage.*</code> attributes. Add a GenAI
      instrumentation to your agent, or set them yourself.{" "}
      <a
        href={ATTRIBUTES_DOCS}
        target="_blank"
        rel="noreferrer"
        className="underline decoration-line-strong underline-offset-4 hover:text-fg"
      >
        Attributes each reading needs
      </a>
    </Callout>
  );
}

import { Disclosure } from "@ratel/design-system/disclosure";
import { PROBLEM_KIND_LABELS, problemLabel } from "@/lib/readings/trace-problems/copy";
import { WITHHELD_REASON_TEXT } from "@/lib/readings/trace-problems/evidence";
import { formatInteger } from "@/lib/synthesis/traces/v2/format";
import type { ProblemsPageModel } from "@/lib/views/health/session-issues/page-model";

/**
 * What the page did not show and why: issues too small for a row, patterns
 * withheld for want of evidence, and what the traces would have to carry to
 * judge them. Shown only when something was left out or is missing. Server-safe.
 */
export function WithheldNote({
  model,
}: {
  model: Pick<ProblemsPageModel, "gaps" | "withheld"> &
    Partial<Pick<ProblemsPageModel, "minor" | "judgedNormal">>;
}) {
  const withheld = model.withheld.reduce((total, entry) => total + entry.issues, 0);
  const minor = model.minor ?? [];
  const smaller = minor.reduce((total, entry) => total + entry.issues, 0);
  if (withheld === 0 && smaller === 0 && model.gaps.length === 0) return null;
  const parts = [
    smaller > 0 ? `${formatInteger(smaller)} smaller ${smaller === 1 ? "issue" : "issues"}` : null,
    withheld > 0
      ? `${formatInteger(withheld)} ${withheld === 1 ? "pattern" : "patterns"} not shown as issues`
      : null,
  ].filter((part): part is string => part !== null);
  const title = parts.length > 0 ? parts.join(" · ") : "What these traces can't show";
  const hint =
    model.gaps.length > 0
      ? `${model.gaps.length} ${model.gaps.length === 1 ? "thing" : "things"} to send to judge more`
      : "Why they were left out";
  return (
    <div
      className="rounded-lg border border-line px-3 py-2"
      data-withheld={withheld}
      data-minor={smaller}
      data-gaps={model.gaps.length}
    >
      <Disclosure title={title} hint={hint}>
        <div className="flex flex-col gap-4 pt-2">
          {minor.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <h3 className="text-xs font-medium text-fg-subtle">
                Smaller issues: real, but too few calls or sessions to be worth a fix yet
              </h3>
              <ul className="flex flex-col gap-1.5">
                {minor.map((entry) => (
                  <li key={entry.kind} className="flex gap-3 text-ui" data-minor-kind={entry.kind}>
                    <span className="w-8 shrink-0 text-right font-medium text-fg tabular-nums">
                      {formatInteger(entry.issues)}
                    </span>
                    <span className="text-fg-muted">{PROBLEM_KIND_LABELS[entry.kind]}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {model.withheld.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {model.withheld.map((entry) => (
                <li
                  key={entry.reason}
                  className="flex gap-3 text-ui"
                  data-withheld-reason={entry.reason}
                >
                  <span className="w-8 shrink-0 text-right font-medium text-fg tabular-nums">
                    {formatInteger(entry.issues)}
                  </span>
                  <span className="flex flex-col gap-1 text-fg-muted">
                    {WITHHELD_REASON_TEXT[entry.reason]}
                    {entry.reason === "judged_normal" && model.judgedNormal?.length ? (
                      <ul
                        className="flex flex-col gap-0.5"
                        data-judged-normal={model.judgedNormal.length}
                      >
                        {model.judgedNormal.map((row) => (
                          <li key={row.id} className="text-fg" data-judged-normal-issue={row.id}>
                            {problemLabel(row)}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {model.gaps.length > 0 ? (
            <div className="flex flex-col gap-3">
              <h3 className="text-xs font-medium text-fg-subtle">To judge more, send</h3>
              {model.gaps.map((gap) => (
                <div key={gap.key} className="flex flex-col gap-0.5 text-ui" data-gap={gap.key}>
                  <p className="text-fg">{gap.send}</p>
                  <p className="text-xs text-fg-muted">
                    {gap.missing} {gap.hides}
                  </p>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </Disclosure>
    </div>
  );
}

import type { JudgeDeps } from "@/lib/views/evals/judge";

/** The tokens that a judge call can use on top of its text. */
const JUDGE_OVERHEAD_TOKENS = 2_000;

/** The same judge, and what it cost Ratel. A call that throws may be charged, so its most counts. */
export function metered(deps: JudgeDeps, spent: { usd: number }): JudgeDeps {
  return {
    ...deps,
    judge: {
      async judgeFor(subject) {
        const judge = await deps.judge.judgeFor(subject);
        if (judge?.payer !== "ratel") return judge;
        return {
          ...judge,
          async ask(request) {
            const most = Buffer.byteLength(JSON.stringify(request), "utf8") + JUDGE_OVERHEAD_TOKENS;
            let tokens = most;
            try {
              const reply = await judge.ask(request);
              tokens = reply.inputTokens;
              return reply;
            } finally {
              spent.usd += tokens * judge.usdPerInputToken;
            }
          },
        };
      },
    },
  };
}

import type { WasteTokens } from "@/lib/readings/trace-problems/waste";
import { formatCompact } from "@/lib/synthesis/traces/v2/format";

/** Tokens in a few characters: "7.8M". Plain, so server and client components share it. */
export const formatTokens = (tokens: WasteTokens): string =>
  formatCompact(tokens.input + tokens.output);

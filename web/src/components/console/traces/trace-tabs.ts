/**
 * A trace's own tabs, the same in TraceView and its skeleton (Ranking joins them when recorded).
 * A module of its own, so TraceView does not pull in the skeletons.
 */
export const TRACE_TAB_LABELS = ["Timeline", "Conversation", "Details"] as const;

/**
 * The bench's three domains. Each gives the same roles to different tool
 * names and error messages, so a rule that scores well on all three reads the
 * failure and not the words of one domain. One domain is held out: a rule is
 * judged on it apart, as on data it was not written from. Made up; no
 * customer's tools.
 */

export interface BenchDomain {
  id: string;
  /** Held out: scored apart, never looked at while a rule is written. */
  heldOut: boolean;
  tools: {
    /** Lists what there is: the first call of most sessions. */
    list: string;
    /** Reads one record. */
    read: string;
    /** Changes one record: where most faults are planted. */
    write: string;
    /** A step another call needs first (a login, a lock, a context). */
    prep: string;
    /** A service that usually takes a second or two. */
    slow: string;
    /** Takes a large body. */
    upload: string;
    /** Called many times in some runs: what a run-level driver is planted on. */
    heavy: string;
    /** Hands the work to a sub-agent: its time is the sub-agent's model calls. */
    delegate: string;
    /** Waits for a person: its time is theirs. */
    wait: string;
  };
  /** A name the agent asks for that the project does not have. */
  missingTool: string;
  errors: {
    /** Says what to change. */
    validation: string;
    /** A bare code. */
    bareCode: string;
    /** The tool's service failed. */
    outage: string;
    /** Needs the prep step first. */
    needsPrep: string;
    /** Not the agent's to do. */
    denied: string;
  };
}

export const BENCH_DOMAINS: readonly BenchDomain[] = [
  {
    id: "support",
    heldOut: false,
    tools: {
      list: "list_tickets",
      read: "get_ticket",
      write: "update_ticket",
      prep: "claim_ticket",
      slow: "lookup_billing",
      upload: "attach_file",
      heavy: "search_kb",
      delegate: "draft_reply",
      wait: "request_signoff",
    },
    missingTool: "fetch_ticket_details",
    errors: {
      validation: 'Field "priority" must be one of low, normal, high',
      bareCode: "validation_failed",
      outage: "503 Service Unavailable: billing service did not answer",
      needsPrep: "Ticket 4411 must be claimed before it can be updated",
      denied: "Permission denied: agents cannot close escalated tickets",
    },
  },
  {
    id: "coding",
    heldOut: false,
    tools: {
      list: "list_files",
      read: "read_file",
      write: "apply_patch",
      prep: "open_workspace",
      slow: "run_tests",
      upload: "write_blob",
      heavy: "grep_repo",
      delegate: "review_change",
      wait: "prompt_developer",
    },
    missingTool: "open_file_contents",
    errors: {
      validation: 'Argument "path" must be a relative path inside the repository',
      bareCode: "E_INVALID",
      outage: "502 Bad Gateway: test runner unavailable",
      needsPrep: "No workspace is open: open a workspace before applying a patch",
      denied: "Permission denied: protected branch cannot be written",
    },
  },
  {
    id: "logs",
    heldOut: true,
    tools: {
      list: "list_streams",
      read: "fetch_events",
      write: "create_alert",
      prep: "select_index",
      slow: "run_aggregation",
      upload: "import_dashboard",
      heavy: "query_logs",
      delegate: "triage_incident",
      wait: "page_oncall",
    },
    missingTool: "get_log_lines",
    errors: {
      validation: 'Parameter "threshold" must be a positive number',
      bareCode: "BAD_REQUEST",
      outage: "504 Gateway Timeout: query engine did not answer",
      needsPrep: "No index selected: select an index before creating an alert",
      denied: "Forbidden: alerts on this stream need an admin role",
    },
  },
];

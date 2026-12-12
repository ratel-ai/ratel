/** How to send traces. Here, and not in a client module, so that a server component can read it. */
export const TRACES_DOCS = "https://docs.ratel.sh/observability";

/**
 * The self-hosting guide's table of the attributes each reading needs (docs/self-hosting/sending-data.md
 * in the open-source repo), where the Overview sends a project whose spans carry no model call.
 */
export const ATTRIBUTES_DOCS =
  "https://github.com/ratel-ai/ratel/blob/main/docs/self-hosting/sending-data.md#attributes-each-reading-needs";

/** How a trace gets its commit (docs/self-hosting/sending-data.md), for Settings > Repositories. */
export const COMMIT_DOCS =
  "https://github.com/ratel-ai/ratel/blob/main/docs/self-hosting/sending-data.md#tie-each-trace-to-its-commit";

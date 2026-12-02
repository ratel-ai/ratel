import { z } from "zod";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { ratelCloudStatus } from "@/lib/views/sandboxes/ratel-cloud-status";

/**
 * `get_ratel_cloud_status`: the Ratel Cloud section of the organization settings as a tool. It
 * calls the same read as the page (`ratelCloudStatus`), sends no request to Ratel Cloud when no
 * key is set, and never gives the key. In the Cloud composition, where the page is a 404, it gives
 * only that Cloud does not connect to itself: no provider and no choice.
 */
export function ratelCloudOperations(
  read: typeof ratelCloudStatus = ratelCloudStatus,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_ratel_cloud_status",
      domain: "account",
      title: "Ratel Cloud connection",
      description:
        "Whether this self-hosted install is connected to Ratel Cloud (RATEL_CLOUD_API_KEY), which Ratel Cloud services are on, their quotas, what leaves the install for each service, and which provider runs the sandboxes now.",
      keywords: ["ratel cloud", "remote services", "sandbox provider", "connection"],
      scope: "organization",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute() {
        const status = await read();
        if (!status.available) return { data: status, hint: status.message };
        const on = status.services.filter((service) => service.on).map((service) => service.title);
        return {
          data: status,
          hint:
            status.state === "connected"
              ? `${status.message} Services on: ${on.join(", ") || "none"}. Sandboxes run on: ${status.sandboxProvider}.`
              : status.message,
        };
      },
    }),
  ];
}

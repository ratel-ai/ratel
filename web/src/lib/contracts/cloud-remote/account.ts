import { z } from "zod";
import { quotaSchema } from "./common";

/** `GET /account`: what the console shows as the state of its Ratel Cloud connection. */
export const accountResponseSchema = z.object({
  organization: z.object({ name: z.string().min(1).max(200) }),
  /** Each service that is on for the organization and that this key may call. */
  services: z.object({ vms: z.boolean(), builds: z.boolean(), simulate: z.boolean() }),
  quotas: z.array(quotaSchema).max(50),
});

export type AccountResponse = z.infer<typeof accountResponseSchema>;

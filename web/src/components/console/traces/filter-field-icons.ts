import {
  Bot,
  CircleDollarSign,
  CircleDot,
  Coins,
  Cpu,
  FlaskConical,
  GitCommitHorizontal,
  Globe,
  ListChecks,
  ListOrdered,
  type LucideIcon,
  Plug,
  Server,
  Split,
  Tag,
  Unlink,
  Wrench,
} from "lucide-react";
import type { FilterFieldId } from "@/lib/synthesis/traces/v2/filters";

/**
 * The icon on the left of each field of the Traces Filter menu (RAT-2220). A `Record` over
 * `FilterFieldId`: a new field does not build until it has one.
 */
export const FILTER_FIELD_ICONS: Record<FilterFieldId, LucideIcon> = {
  status: CircleDot,
  model: Cpu,
  tool: Wrench,
  service: Server,
  environment: Globe,
  release: Tag,
  commit: GitCommitHorizontal,
  agent: Bot,
  server: Plug,
  task: ListChecks,
  experiment: FlaskConical,
  variant: Split,
  stepName: ListOrdered,
  unlinked: Unlink,
  cost: CircleDollarSign,
  tokens: Coins,
};

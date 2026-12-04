import { beforeAfterHandler } from "./before-after";
import { defaultBranchHandler } from "./default-branch";
import { detectOnPushHandler } from "./detect-on-push";
import { installationHandler } from "./installation";
import { rebuildHandler } from "./rebuild";
import { recordCommitHandler } from "./record-commit";
import { sourceBuildHandler } from "./source-build";
import { storeEventHandler } from "./store-event";
import type { WebhookHandler } from "./types";

export type {
  HandlerBody,
  HandlerContext,
  HandlerDeps,
  ParsedDelivery,
  RecordedCommit,
  SkippedProject,
  WebhookHandler,
} from "./types";

/** Every handler of GitHub webhook events, in the order they run. Add a handler here. */
export const webhookHandlers: readonly WebhookHandler[] = [
  recordCommitHandler,
  installationHandler(),
  defaultBranchHandler(),
  detectOnPushHandler,
  rebuildHandler,
  sourceBuildHandler,
  beforeAfterHandler,
  storeEventHandler,
];

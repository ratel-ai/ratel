import { getLogger } from "@/lib/platform/logger";
import { type AlertChartImage, alertChartImage } from "@/lib/views/alerts/chart";
import {
  recordAccess,
  type SealedChannel,
  type SealedDestination,
  type SealedWebhook,
  sealedDestinationsOfRule,
  webhookOf,
} from "@/lib/views/alerts/destinations";
import type { AlertNotice, AlertNotifier } from "@/lib/views/alerts/notifier";
import { slackNoticeMessage } from "@/lib/views/alerts/slack-message";
import { type AlertSlackMessage, recordSlackMessage } from "@/lib/views/alerts/slack-messages";
import { type PostResult, type PostWebhook, postWebhook } from "@/lib/views/alerts/webhook-post";
import { deploymentOrigin } from "@/lib/views/slack/app";
import {
  postToChannel,
  type SlackWorkspaceDeps,
  uploadToChannel,
} from "@/lib/views/slack/channels";
import { isChannelError, slackErrorText } from "@/lib/views/slack/errors";
import { slackWorkspace } from "@/lib/views/slack/workspace";

export interface SlackDeps extends PostDeps {
  destinationsOf(ruleId: string): Promise<SealedDestination[]>;
  /** This deployment's origin, for the link. */
  baseUrl: string;
  /** The chart of a fired rule of the form, or null. */
  chart(notice: AlertNotice): Promise<AlertChartImage | null>;
  /** The longest wait for a chart's upload, after its text: `CHART_UPLOAD_MS` by default. */
  chartUploadMs?: number;
  /** Keeps where the app's message is, for a reply in its thread. */
  recordMessage(message: AlertSlackMessage): Promise<void>;
}

/** A chart's upload holds the delivery this long at most, for each channel. */
const CHART_UPLOAD_MS = 6_000;

const logger = getLogger("alerts/slack");

/** How a message leaves: by webhook, or by the organization's Slack app. */
export interface PostDeps {
  post: PostWebhook;
  workspace: SlackWorkspaceDeps;
  /** Keeps why the app could not post to a channel; null: it could. */
  recordAccess(destinationId: string, accessError: string | null): Promise<void>;
  /** The secret key of the webhook URLs; the configuration's by default. */
  key?: string;
}

/**
 * The notifier that posts to the Slack destinations of the rule, each on its own. A channel of the
 * app gets the text first; the chart of a fire is its follow-up, which the delivery runs after it
 * kept `sentTo`. A retry skips a channel that has the text, so it never repeats either.
 */
export function slackNotifier(deps?: SlackDeps): AlertNotifier {
  return {
    async send(notice: AlertNotice) {
      const all = deps ?? defaultDeps();
      const destinations = await all.destinationsOf(notice.ruleId);
      const message = slackNoticeMessage(notice, all.baseUrl);
      const sentTo = [...notice.sentTo];
      const errors: string[] = [];
      const charted: SealedChannel[] = [];
      const pending = destinations.filter(({ id }) => !notice.sentTo.includes(id));
      // Read beside the texts, once for every channel; a webhook takes no file.
      const chart =
        notice.kind === "fire" && pending.some(({ kind }) => kind === "slack_channel")
          ? all.chart(notice).catch(() => null)
          : Promise.resolve(null);
      await Promise.all(
        pending.map(async (destination) => {
          const result = await postTo(destination, message, all);
          if (!result.ok) {
            errors.push(`${destination.name}: ${result.error}`);
            return;
          }
          sentTo.push(destination.id);
          if (destination.kind === "slack_channel") charted.push(destination);
          if (destination.kind === "slack_channel" && result.ts) {
            // A failed write must not repeat a message that arrived: the reply is lost, not the alert.
            await all
              .recordMessage({
                eventId: notice.eventId,
                destinationId: destination.id,
                organizationId: destination.organizationId,
                teamId: destination.teamId,
                channelId: destination.channelId,
                ts: result.ts,
              })
              .catch(() => {});
          }
        }),
      );
      const error = errors.length > 0 ? errors.join(" ") : null;
      if (charted.length === 0) return { sentTo, error };
      // After the delivery kept `sentTo`: the chart never repeats the text.
      const followUp = async () => {
        const image = await chart;
        if (!image) return;
        await Promise.all(
          charted.map((destination) =>
            postChart(destination, image, notice, all, all.chartUploadMs),
          ),
        );
      };
      return { sentTo, error, followUp };
    },
  };
}

/** What a post did: the app's message has its `ts`, a webhook's has none. */
type Posted = PostResult & { ts?: string | null };

/** Open, check and post. Never throws, and its error never holds a secret. */
export async function postTo(
  destination: SealedDestination,
  message: { text: string },
  deps: PostDeps = defaultPost(),
): Promise<Posted> {
  return destination.kind === "webhook"
    ? postToWebhook(destination, message, deps)
    : postByApp(destination, message, deps);
}

/**
 * The chart after its text, at best: a failure is logged and the message stays sent. A channel's
 * `access_error` stays the text's: the text arrived.
 */
async function postChart(
  destination: SealedChannel,
  image: AlertChartImage,
  notice: AlertNotice,
  deps: PostDeps,
  timeoutMs: number = CHART_UPLOAD_MS,
): Promise<void> {
  const { png, filename, title, altText } = image;
  const file = { bytes: png, filename, title, altText };
  let timer: NodeJS.Timeout | undefined;
  let code: string | null;
  try {
    const result = await Promise.race([
      uploadToChannel(destination, file, deps.workspace),
      new Promise<{ ok: false; code: string }>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, code: "timeout" }), timeoutMs);
      }),
    ]);
    code = result.ok ? null : result.code;
  } catch (error) {
    code = error instanceof Error ? error.name : "unknown";
  } finally {
    clearTimeout(timer);
  }
  if (code !== null)
    logger.warn(
      { rule_id: notice.ruleId, destination_id: destination.id, code },
      "alert chart not posted",
    );
}

async function postByApp(
  destination: SealedChannel,
  message: { text: string },
  deps: PostDeps,
): Promise<Posted> {
  let result: Awaited<ReturnType<typeof postToChannel>>;
  try {
    result = await postToChannel(destination, message, deps.workspace);
  } catch {
    return { ok: false, error: "The message could not be sent." };
  }
  // A failed write must not repeat a message that arrived.
  const keep = (accessError: string | null) =>
    deps.recordAccess(destination.id, accessError).catch(() => {});
  if (result.ok) {
    if (destination.accessError !== null) await keep(null);
    return result;
  }
  if (isChannelError(result.code)) await keep(result.code);
  return { ok: false, error: slackErrorText(result.code) };
}

async function postToWebhook(
  destination: SealedWebhook,
  message: { text: string },
  { post, key }: PostDeps,
): Promise<PostResult> {
  let url: URL | null;
  try {
    url = webhookOf(destination, key);
  } catch {
    return {
      ok: false,
      error: "The stored webhook URL cannot be opened. Was RATEL_SECRET_KEY changed?",
    };
  }
  if (!url) return { ok: false, error: "The stored webhook URL is not a Slack address." };
  return post(url, message);
}

function defaultPost(): PostDeps {
  return {
    post: (url, body) => postWebhook(url, body),
    workspace: slackWorkspace(),
    recordAccess: (id, accessError) => recordAccess(id, accessError),
  };
}

function defaultDeps(): SlackDeps {
  return {
    ...defaultPost(),
    destinationsOf: (ruleId) => sealedDestinationsOfRule(ruleId),
    baseUrl: deploymentOrigin(),
    chart: (notice) => alertChartImage(notice),
    recordMessage: (message) => recordSlackMessage(message),
  };
}

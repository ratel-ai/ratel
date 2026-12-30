"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { SplitCardEvidence } from "@ratel/design-system/split-card";
import { SegmentedControl } from "@ratel/design-system/tabs";
import { toast } from "@ratel/design-system/toast";
import { useCopyToClipboard } from "@ratel/design-system/use-copy-to-clipboard";
import { Cable, Check, CircleCheck, Copy, Download } from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import {
  firstDataArrivedAction,
  sendTestTraceAction,
} from "@/app/(console)/project/[projectId]/setup-actions";
import { useCardLook } from "@/components/console/agent/CardLook";
import { ApiKeyRow } from "@/components/console/onboarding/ApiKeyRow";
import { CaptureConsentPanel } from "@/components/console/onboarding/CaptureConsentPanel";
import { SdkQuickstart } from "@/components/console/onboarding/SdkQuickstart";
import { useConnectCode } from "@/components/console/onboarding/use-connect-code";
import { usePollChange } from "@/components/console/onboarding/use-first-data-poll";
import { onboardingTracesTarget } from "@/lib/console/connect/onboarding";
import { freshKeys } from "@/lib/console/onboarding/fresh-key";
import { landscapeOf } from "@/lib/console/onboarding/landscape";
import { IMPORT_PARAM, IMPORT_VALUE } from "@/lib/console/onboarding/plan/address";
import { terminalCommand } from "@/lib/console/onboarding/plan/terminal";
import { buildQuickstartSet, type QuickstartLang } from "@/lib/console/onboarding/quickstart";
import { useOnboardingCard } from "@/lib/contracts/onboarding-card";
import { setupPrompt } from "@/lib/views/sandboxes/setup-prompt";
import { justArrived } from "./arrival";
import { useKept } from "./hold";
import { ListeningGround, WAVE_MS } from "./ListeningGround";
import { useSetupBody } from "./parts";
import {
  QuietButton,
  SetupCardActions,
  SetupCardFrame,
  type SetupCardView,
} from "./SetupCardFrame";
import { useNextLandscapes } from "./SetupLandscape";

type Way = "agent" | "terminal" | "manual";

/** The first run comes at night, and then it is day. */
const NEXT = [landscapeOf("celebration", "night"), landscapeOf("celebration", "sunrise")];

const WAYS: readonly { value: Way; label: string }[] = [
  { value: "agent", label: "Coding agent" },
  { value: "terminal", label: "Terminal" },
  { value: "manual", label: "Manual" },
];

const COPY: Record<Way, string> = {
  agent: "Copy prompt",
  terminal: "Copy command",
  manual: "Copy code",
};

export type TracesSetup = {
  projectName: string;
  /** The project's slug: the `service.name` of its traces. */
  serviceName: string;
  ratelUrl: string;
  ingestUrl: string;
  /** The console's test trace is in: the address and a key work. */
  tested: boolean;
};

/**
 * Send your first trace: one way at a time, with the thing to copy. The card listens: when a run of
 * the person's own agent arrives, the first run's card takes its place with no reload. The key that
 * the welcome card made shows where a way needs it, while this tab still has it.
 */
export function TracesCard({
  projectId,
  card,
  setup,
  helpLink,
  keyNote,
  importer,
}: {
  projectId: string;
  card: SetupCardView;
  setup: TracesSetup;
  /** The words of the link to the edition's help card; null with none. */
  helpLink: string | null;
  /** Where the key goes and how to make one, when this tab lost it. */
  keyNote: ReactNode;
  /** The edition's importer of past runs; null without one. */
  importer: ReactNode;
}) {
  const room = useSetupBody();
  const asked = useSearchParams().get(IMPORT_PARAM) === IMPORT_VALUE;
  const [importing, setImporting] = useKept("traces.importing", asked && importer !== null);
  const [way, setWay] = useKept<Way>("traces.way", "agent");
  const [lang, setLang] = useKept<QuickstartLang>("traces.lang", "otel");
  const [content, setContent] = useKept("traces.content", false);
  // A key for traces only. A person who pastes the prompt or the command never sees it.
  const connect = useConnectCode(projectId, way !== "manual");
  const text = useMemo(() => {
    const { projectName, serviceName, ratelUrl, ingestUrl } = setup;
    if (way === "agent") {
      return setupPrompt(
        onboardingTracesTarget({
          id: projectId,
          name: projectName,
          slug: serviceName,
          ratelUrl,
          ingestUrl,
          captureContent: content,
          connectCode: connect.code,
        }),
      );
    }
    const target = { endpoint: ingestUrl, serviceName, captureContent: content };
    return way === "terminal"
      ? terminalCommand({ ...target, ratelUrl, connectCode: connect.code })
      : buildQuickstartSet(target)[lang].code;
  }, [way, lang, content, connect.code, projectId, setup]);

  // The sentence and its switch are for what the person copies: `ratel connect` only saves a key,
  // and the curl call sends one fixed span.
  const deck = useCardLook() === "deck";
  // The run is here: one wave goes through the ground, and then the next card comes.
  const [heard, setHeard] = useState(false);
  // The first run has the next card, and it comes with no warning.
  useNextLandscapes(deck ? NEXT : []);
  const ways = (
    <SegmentedControl
      label="How to connect"
      options={[...WAYS]}
      value={way}
      onValueChange={setWay}
      className={deck ? "setup-ways" : undefined}
    />
  );
  const captures = way === "terminal" ? !connect.code : !(way === "manual" && lang === "curl");

  return (
    <SetupCardFrame
      projectId={projectId}
      card={card}
      actions={
        <SetupCardActions words={card.words} quiet={<HelpLink label={helpLink} />}>
          {importing ? (
            <Button className="rounded-full" onClick={() => setImporting(false)}>
              Send new runs
            </Button>
          ) : (
            <CopyButton text={text} label={COPY[way]} waits={connect.minting} />
          )}
        </SetupCardActions>
      }
      evidence={
        <SplitCardEvidence
          // On a phone the ways go under the title: beside it they leave no room for its words.
          className="[&>header]:h-auto [&>header]:min-h-7 [&>header]:flex-wrap [&_h4]:basis-36"
          icon={importing ? <Download strokeWidth={1.5} /> : <Cable strokeWidth={1.5} />}
          title={importing ? "Import past runs" : "Connect your agent"}
          heading={importing ? undefined : ways}
          fact={importing ? null : ways}
          footer={
            <Listening
              projectId={projectId}
              tested={setup.tested}
              heard={heard}
              onHear={deck ? () => setHeard(true) : null}
              onImport={importer && !importing ? () => setImporting(true) : null}
            />
          }
        >
          <div className={cn("flex flex-col gap-4", deck ? "flex-1" : room.centered)}>
            {importing ? (
              importer
            ) : (
              <>
                <WayBody
                  key={way}
                  projectId={projectId}
                  way={way}
                  text={text}
                  minting={connect.minting}
                  coded={Boolean(connect.code)}
                  setup={setup}
                  content={content}
                  onLang={setLang}
                  keyNote={keyNote}
                />
                {captures ? <Reading content={content} onContent={setContent} /> : null}
                {deck ? <ListeningGround heard={heard} /> : null}
              </>
            )}
          </div>
        </SplitCardEvidence>
      }
    />
  );
}

/** What Ratel reads of a run, in one line; "Change" opens the switch and the whole account. */
function Reading({
  content,
  onContent,
}: {
  content: boolean;
  onContent: (content: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col gap-3 text-ui text-fg-subtle">
      <p className="flex flex-wrap items-center gap-x-2">
        <span role="status">
          {content
            ? "Ratel reads prompts, replies and tool data."
            : "Ratel reads no prompts or replies."}
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="rounded-sm text-fg-muted underline decoration-line-strong underline-offset-4 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          {open ? "Close" : "Change"}
        </button>
      </p>
      <div id={id} hidden={!open}>
        <CaptureConsentPanel captureContent={content} onCaptureContentChange={onContent} />
      </div>
    </div>
  );
}

/** What to copy, in the way the person picked. */
function WayBody({
  projectId,
  way,
  text,
  minting,
  coded,
  setup,
  content,
  onLang,
  keyNote,
}: {
  projectId: string;
  way: Way;
  text: string;
  minting: boolean;
  /** A connect code saves the key by itself. */
  coded: boolean;
  setup: TracesSetup;
  content: boolean;
  onLang: (lang: QuickstartLang) => void;
  keyNote: ReactNode;
}) {
  const fresh = useSyncExternalStore(
    freshKeys.subscribe,
    () => freshKeys.read(projectId),
    () => undefined,
  );
  const deck = useCardLook() === "deck";
  // Hidden while a code is on its way, so the key does not flash.
  const key =
    way !== "manual" && (coded || minting) ? null : fresh ? (
      <ApiKeyRow
        apiKey={fresh.apiKey}
        keyRevealable={fresh.keyRevealable}
        className={deck ? "setup-key" : undefined}
      />
    ) : (
      keyNote
    );
  if (way === "manual") {
    return (
      <>
        <SdkQuickstart
          endpoint={setup.ingestUrl}
          serviceName={setup.serviceName}
          captureContent={content}
          onLangChange={onLang}
          maxHeight={150}
        />
        {key}
      </>
    );
  }
  return (
    <>
      {/* A region that scrolls: a drag in it selects the text, and never moves the card. */}
      <section
        aria-label={way === "agent" ? "The prompt" : "The command"}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls takes the keyboard.
        tabIndex={0}
        data-card-scroll
        data-short={way === "terminal" ? "" : undefined}
        className={cn(
          deck
            ? "setup-prompt"
            : "touch-auto overflow-y-auto rounded-lg bg-rail px-4 py-3 font-mono text-xs leading-5 whitespace-pre-wrap text-fg-muted outline-none [overflow-wrap:anywhere] focus-visible:ring-2 focus-visible:ring-focus",
          !deck && (way === "agent" ? "h-40" : "max-h-40"),
          minting && "opacity-60",
        )}
      >
        {text}
      </section>
      <p className="text-ui text-pretty text-fg-subtle">
        {way === "agent"
          ? "Paste it in Claude Code, Cursor or Codex. One prompt does the setup."
          : coded
            ? "Run it in your agent's folder, then run your agent once. It saves the key in .env."
            : "For an agent that already sends OpenTelemetry traces."}
      </p>
      {key}
    </>
  );
}

function CopyButton({ text, label, waits }: { text: string; label: string; waits: boolean }) {
  const { acted } = useOnboardingCard();
  const { copyStatus, copyToClipboard } = useCopyToClipboard();
  const copied = copyStatus === "copied";
  return (
    <Button
      variant="primary"
      className="rounded-full"
      disabled={waits}
      onClick={() => {
        acted();
        void copyToClipboard(text).then((done) => {
          if (done) return;
          toast({
            title: "Couldn't copy it",
            description: "Your browser blocked the clipboard. Select the text and copy it.",
            tone: "danger",
          });
        });
      }}
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{copied ? "Copied" : label}</span>
    </Button>
  );
}

function HelpLink({ label }: { label: string | null }) {
  const { openHelp } = useOnboardingCard();
  // Nothing works without a run, so there is no "Not now" in its place.
  return label && openHelp ? <QuietButton onClick={openHelp}>{label}</QuietButton> : <span />;
}

/** The line that listens for the first run, with a test of the address and the way to past runs. */
function Listening({
  projectId,
  tested,
  heard,
  onHear,
  onImport,
}: {
  projectId: string;
  tested: boolean;
  /** The run is here, and the ground shows it. */
  heard: boolean;
  /** Shows that the run is here before the next card comes; null in the plain look. */
  onHear: (() => void) | null;
  onImport: (() => void) | null;
}) {
  const { refresh } = useOnboardingCard();
  const [sending, startSending] = useTransition();
  const [sent, setSent] = useState(tested);
  const next = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(next.current), []);
  usePollChange(async () => (await firstDataArrivedAction(projectId)).arrived, {
    // Until the next card is here: a read in the middle of an ingest can still find no run.
    again: true,
    onChange: () => {
      justArrived.mark(projectId);
      const waves = onHear && !heard && !matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!waves) return refresh();
      onHear();
      next.current = window.setTimeout(refresh, WAVE_MS);
    },
  });
  useEffect(() => {
    if (tested) setSent(true);
  }, [tested]);

  const test = () =>
    startSending(async () => {
      const answer = await sendTestTraceAction(projectId).catch(() => ({
        ok: false as const,
        message: "The request did not finish. Try again.",
      }));
      if (answer.ok) setSent(true);
      else toast({ title: "The test failed", description: answer.message, tone: "danger" });
    });

  return (
    // On a phone the actions go under the words when both do not fit on one line: each line is as
    // tall as a button, and the words keep the space that they have in a footer of one line.
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1 py-[9px] @min-[440px]/split:flex-nowrap @min-[440px]/split:py-0">
      <p className="flex min-h-7 min-w-0 flex-auto items-center gap-2.5 [&>:first-child]:shrink-0 @min-[440px]/split:flex-1">
        {heard ? (
          <span aria-hidden className="mx-1 size-2 rounded-full bg-accent-mark" />
        ) : sent ? (
          <CircleCheck aria-hidden className="size-4 text-success" strokeWidth={1.75} />
        ) : (
          <DotLoader label="Listening for your first trace" size="sm" />
        )}
        <span aria-hidden={!sent && !heard} role={sent || heard ? "status" : undefined}>
          {heard
            ? "Your first run is here"
            : sent
              ? "The test arrived. Now run your agent."
              : "Listening for your first trace"}
        </span>
      </p>
      {!sent || onImport ? (
        <div className="-ml-2.5 flex items-center gap-2.5 @min-[440px]/split:ml-0">
          {sent ? null : (
            <QuietButton disabled={sending} onClick={test}>
              {sending ? "Sending…" : "Send a test"}
            </QuietButton>
          )}
          {onImport ? <QuietButton onClick={onImport}>Import past runs</QuietButton> : null}
        </div>
      ) : null}
    </div>
  );
}

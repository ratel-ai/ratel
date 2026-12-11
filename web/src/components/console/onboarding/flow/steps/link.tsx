import { StepPanelFrame } from "./frame";
import type { StepPanelProps } from "./types";

type LinkWords = { description: string; done: string; label: string };

/** A step whose own panel is not built yet: what it is for, and the console page where it is done. */
function LinkStepPanel({ step, consoleHref, words }: StepPanelProps & { words: LinkWords }) {
  return (
    <StepPanelFrame
      step={step}
      description={words.description}
      done={words.done}
      link={{ label: words.label, href: consoleHref }}
    />
  );
}

const GITHUB: LinkWords = {
  description:
    "Install the Ratel GitHub App on your agent's repository and link it. Ratel then finds the code agents in it.",
  done: "A repository is linked.",
  label: "Link a repository",
};

const SLACK: LinkWords = {
  description:
    "Install the Ratel Slack app for your organization, so alerts and the agents can post in your channels.",
  done: "Slack is connected.",
  label: "Connect Slack",
};

/** GitHub, until `github.tsx` lands: the link to Settings › Repositories. */
export function GithubLinkStep(props: StepPanelProps) {
  return <LinkStepPanel {...props} words={GITHUB} />;
}

/** Slack, until `slack.tsx` lands: the link to the organization's Slack settings. */
export function SlackLinkStep(props: StepPanelProps) {
  return <LinkStepPanel {...props} words={SLACK} />;
}

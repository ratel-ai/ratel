/**
 * How an agent reads a prompt or a model from the Catalog, in TypeScript and Python, with the
 * item's own name, as the SDK's README shows it (`platform.experimentalAgentConfig`). The fallback
 * is the value the code keeps: the agent uses it when the platform cannot be reached or the item
 * is not published.
 */

const TS_SETUP = [
  "const r = ratel({ platform: { experimentalAgentConfig: true } });",
  "await r.platform.ready();",
  "const { prompts, models } = r.platform.experimentalAgentConfig;",
  "",
  "// On each request: a local read, no network call.",
];

const PY_SETUP = [
  'r = ratel(platform={"experimental_agent_config": True})',
  "await r.platform.ready()",
  "config = r.platform.experimental_agent_config",
  "",
  "# On each request: a local read, no network call.",
];

function tsVariables(variables: readonly string[]): string {
  return variables.length === 0
    ? ""
    : `  variables: { ${variables.map((name) => `${name}: …`).join(", ")} },\n`;
}

function pyVariables(variables: readonly string[]): string {
  return variables.length === 0
    ? ""
    : `    variables={${variables.map((name) => `"${name}": ...`).join(", ")}},\n`;
}

export function promptSnippets(name: string, variables: readonly string[]) {
  return [
    {
      label: "TypeScript",
      code: [
        ...TS_SETUP,
        `const prompt = prompts.get("${name}", {`,
        `${tsVariables(variables)}  fallback: SYSTEM_PROMPT, // the prompt in your code`,
        "});",
        "await generateText({ model, system: prompt.text, tools, messages });",
      ].join("\n"),
    },
    {
      label: "Python",
      code: [
        ...PY_SETUP,
        "prompt = config.prompts.get(",
        `    "${name}",`,
        `${pyVariables(variables)}    fallback=SYSTEM_PROMPT,  # the prompt in your code`,
        ")",
        "agent = Agent(model, system_prompt=prompt.text)",
      ].join("\n"),
    },
  ];
}

export function modelSnippets(name: string, provider: string, model: string) {
  return [
    {
      label: "TypeScript",
      code: [
        ...TS_SETUP,
        `const m = models.get("${name}", {`,
        `  fallback: { provider: "${provider}", model: "${model}" }, // the model in your code`,
        "});",
        "// A model never holds a key: your code builds the client with its own.",
        "await generateText({ model: providers[m.provider](m.model), ...m.settings, messages });",
      ].join("\n"),
    },
    {
      label: "Python",
      code: [
        ...PY_SETUP,
        "m = config.models.get(",
        `    "${name}",`,
        `    fallback={"provider": "${provider}", "model": "${model}"},  # the model in your code`,
        ")",
        "# A model never holds a key: your code builds the client with its own.",
        'agent = Agent(f"{m.provider}:{m.model}", model_settings=m.settings)',
      ].join("\n"),
    },
  ];
}

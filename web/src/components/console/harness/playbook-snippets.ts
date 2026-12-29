/**
 * How an agent adds the live playbook to its system prompt, in TypeScript and Python. The published
 * SDK does not read the playbook, so the code calls `GET /v1/agent-config`. With no live playbook,
 * and when Ratel does not answer, the agent keeps the prompt that it has.
 */
export function playbookSnippets(url: string) {
  return [
    {
      label: "TypeScript",
      code: `async function withPlaybook(systemPrompt: string): Promise<string> {
  try {
    const response = await fetch("${url}", {
      headers: { Authorization: \`Bearer \${process.env.RATEL_API_KEY}\` },
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return systemPrompt;
    const { playbook } = await response.json();
    return playbook ? \`\${systemPrompt}\\n\\n\${playbook.text}\` : systemPrompt;
  } catch {
    return systemPrompt; // Ratel did not answer: go on without the playbook.
  }
}

// Call it when a session starts, or keep the answer for a minute.
const system = await withPlaybook(SYSTEM_PROMPT);`,
    },
    {
      label: "Python",
      code: `import json
import os
import urllib.request


def with_playbook(system_prompt: str) -> str:
    request = urllib.request.Request(
        "${url}",
        headers={"Authorization": f"Bearer {os.environ['RATEL_API_KEY']}"},
    )
    try:
        with urllib.request.urlopen(request, timeout=2) as response:
            playbook = json.load(response).get("playbook")
    except (OSError, ValueError):
        return system_prompt  # Ratel did not answer: go on without the playbook.
    return f"{system_prompt}\\n\\n{playbook['text']}" if playbook else system_prompt


# Call it when a session starts, or keep the answer for a minute.
system = with_playbook(SYSTEM_PROMPT)`,
    },
  ];
}

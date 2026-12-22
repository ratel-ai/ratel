/** The Agent sections' header words, shared by their pages and views. */

export const AGENT_TITLE = "Agent";

export function routinesDescription(projectName: string): string {
  return `The ${projectName} project's agent runs these routines on their own and puts what it finds in Needs you.`;
}

export function memoryDescription(projectName: string): string {
  return `What the ${projectName} project's agent remembers: facts, and the team's feedback on its cards. Each run gets the items that matter to its work.`;
}

export function usageDescription(projectName: string): string {
  return `The ${projectName} project's agent answers with the project's data.`;
}

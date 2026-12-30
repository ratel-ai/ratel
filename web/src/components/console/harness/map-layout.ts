import type { AgentMap, PartId } from "@/lib/views/harness/map-model";

/** Where the parts and the lines of the agent map are, on a picture of 1080 by 520. Pure. */

export type NodeId = PartId | "user" | "answer";
export type WireId = "ask" | "prompt" | "playbook" | "skills" | "tools" | "call" | "back" | "reply";

type Place = { x: number; y: number; w: number; h: number };

export const PLACES: Record<NodeId, Place> = {
  user: { x: 40, y: 224, w: 170, h: 88 },
  prompt: { x: 330, y: 40, w: 190, h: 88 },
  playbook: { x: 555, y: 40, w: 190, h: 88 },
  skills: { x: 780, y: 40, w: 190, h: 88 },
  llm: { x: 440, y: 214, w: 220, h: 108 },
  tools: { x: 345, y: 385, w: 190, h: 88 },
  calls: { x: 565, y: 385, w: 190, h: 88 },
  answer: { x: 870, y: 224, w: 170, h: 88 },
};

export const WIRES: Record<WireId, string> = {
  ask: "M210 268 H440",
  prompt: "M425 128 C425 180 500 160 505 214",
  playbook: "M650 128 C650 170 560 170 555 214",
  skills: "M875 128 C875 190 610 160 600 214",
  tools: "M440 385 C440 350 500 350 505 322",
  call: "M590 322 C595 354 660 344 660 385",
  back: "M700 385 C700 344 652 354 640 322",
  reply: "M660 268 H870",
};

/** One step of a run: what it says, and what lights up. */
export type Step = { text: string; wires: WireId[]; nodes: NodeId[] };

/**
 * The steps of a real run of this agent, in order. A part that the traces do not show has no step,
 * except the prompt: each agent has one.
 */
export function stepsOf(map: AgentMap): Step[] {
  const known = (id: PartId) => map.parts.some((part) => part.id === id && part.known);
  const given = (["prompt", "playbook", "skills"] as const).filter(
    (id) => id === "prompt" || known(id),
  );
  const names = given.map((id) => (id === "prompt" ? "system prompt" : id));
  const list =
    names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join("");
  return [
    { text: "The user asks", wires: ["ask"], nodes: ["user", "llm"] },
    {
      text: `The ${list} ${names.length > 1 ? "give" : "gives"} the instructions`,
      wires: [...given],
      nodes: [...given, "llm"],
    },
    ...(known("tools")
      ? [
          {
            text: "The model sees which tools it can use",
            wires: ["tools" as const],
            nodes: ["tools" as const, "llm" as const],
          },
        ]
      : []),
    ...(known("calls")
      ? [
          { text: "It calls a tool", wires: ["call" as const], nodes: ["calls" as const] },
          {
            text: "It reads the result, and repeats if needed",
            wires: ["back" as const],
            nodes: ["llm" as const],
          },
        ]
      : []),
    { text: "It answers the user", wires: ["reply"], nodes: ["answer"] },
  ];
}

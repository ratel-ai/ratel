import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type AgentKeyProfile,
  type CodeAgentProfile,
  chooseLinks,
  frameworkOfKey,
  LINK_THRESHOLD,
  scorePair,
} from "./score";

const agent = (over: Partial<CodeAgentProfile> = {}): CodeAgentProfile => ({
  id: "a1",
  name: "Support",
  folder: "agents/support",
  repository: null,
  framework: null,
  model: null,
  tools: [],
  prompts: [],
  ...over,
});

const key = (over: Partial<AgentKeyProfile> = {}): AgentKeyProfile => ({
  agentKey: "other",
  models: [],
  tools: [],
  prompts: [],
  scopes: [],
  providers: [],
  callers: [],
  ...over,
});

const MANY = { agents: 2, rootKeys: 2 };

describe("scorePair", () => {
  test("a name match links, by the exact or the normalized name or folder", () => {
    for (const agentKey of ["Support", "support", "support-agent", "SupportBot"]) {
      const { score, source } = scorePair(agent(), key({ agentKey }), MANY);
      assert.equal(source, "name", agentKey);
      assert.ok(score >= LINK_THRESHOLD, agentKey);
    }
    assert.equal(
      scorePair(agent({ name: "x" }), key({ agentKey: "support" }), MANY).source,
      "name",
    );
  });

  test("names compare without case, separators and noise words", () => {
    for (const agentKey of ["acme-assistant", "acme.agentic-chat", "Acme API", "acme_prod"]) {
      const { reasons } = scorePair(
        agent({ name: "acme", folder: "src" }),
        key({ agentKey }),
        MANY,
      );
      assert.equal(reasons[0]?.signal, "name", agentKey);
    }
    // A key of noise words only names nothing.
    assert.deepEqual(
      scorePair(agent({ name: "assistant", folder: "x" }), key({ agentKey: "assistant-bot" }), MANY)
        .reasons,
      [],
    );
  });

  test("a key or scope named after the repository is evidence, not a link on its own", () => {
    const repo = agent({ name: "chat", folder: "apps/web", repository: "acme-labs/acme" });
    for (const k of [key({ agentKey: "acme-assistant" }), key({ scopes: ["acme"] })]) {
      const { score, reasons } = scorePair(repo, k, MANY);
      assert.deepEqual(
        reasons.map((reason) => reason.signal),
        ["repository"],
      );
      assert.ok(score < LINK_THRESHOLD);
    }
  });

  test("the same tools alone link, with source tools", () => {
    const tools = ["refund_order", "lookup_order", "docs"];
    const { score, source } = scorePair(
      agent({ name: "x", folder: "y", tools }),
      key({ tools }),
      MANY,
    );
    assert.deepEqual([score, source], [0.6, "tools"]);
  });

  test("a model match alone stays under the threshold", () => {
    const { score, source } = scorePair(
      agent({ name: "x", model: "gpt-5.1" }),
      key({ models: ["openai/gpt-5.1-2025-11-13"] }),
      MANY,
    );
    assert.equal(source, "model");
    assert.ok(score < LINK_THRESHOLD);
  });

  test("tools, model and prompt add up", () => {
    const { score } = scorePair(
      agent({
        name: "x",
        model: "gpt-5.1",
        tools: ["refund_order", "lookup_order"],
        prompts: ["You help customers with their orders."],
      }),
      key({
        models: ["gpt-5.1"],
        tools: ["refund_order", "lookup_order", "escalate"],
        prompts: ["You help customers with their orders. Be brief."],
      }),
      MANY,
    );
    assert.ok(score > 0.6 && score < 1, String(score));
  });

  test("each reason says what matched", () => {
    const { reasons } = scorePair(
      agent({ name: "beluga", framework: "claude-agent-sdk" }),
      key({ agentKey: "claude", providers: ["anthropic"] }),
      { agents: 1, rootKeys: 2 },
    );
    assert.deepEqual(
      reasons.map((reason) => reason.signal),
      ["framework", "provider", "only-agent"],
    );
    assert.match(reasons[0].text, /claude-agent-sdk/);
  });

  test("a key of another framework is a conflict that weighs against the pair", () => {
    const { score, reasons } = scorePair(
      agent({ name: "beluga", framework: "claude-agent-sdk" }),
      key({ agentKey: "codex" }),
      { agents: 1, rootKeys: 2 },
    );
    assert.ok(score < LINK_THRESHOLD);
    const conflict = reasons.find((reason) => reason.weight < 0);
    assert.equal(conflict?.signal, "framework");
    assert.match(conflict?.text ?? "", /codex/);
  });
});

describe("frameworkOfKey", () => {
  test("the key name or the instrumentation scope names the framework", () => {
    assert.equal(frameworkOfKey(key({ agentKey: "claude" })), "claude-agent-sdk");
    assert.equal(frameworkOfKey(key({ agentKey: "Claude Code" })), "claude-agent-sdk");
    assert.equal(frameworkOfKey(key({ agentKey: "codex" })), "codex");
    assert.equal(
      frameworkOfKey(key({ scopes: ["openinference.instrumentation.openai_agents"] })),
      "openai-agents",
    );
    assert.equal(frameworkOfKey(key({ scopes: ["ai"] })), "vercel-ai");
    assert.equal(frameworkOfKey(key({ scopes: ["pydantic-ai"] })), "pydantic-ai");
    assert.equal(frameworkOfKey(key({ scopes: ["@mastra/core"] })), "mastra");
    assert.equal(frameworkOfKey(key({ scopes: ["@mastra/otel-exporter"] })), "mastra");
    assert.equal(
      frameworkOfKey(key({ scopes: ["opentelemetry.instrumentation.openai_agents"] })),
      "openai-agents",
    );
    assert.equal(frameworkOfKey(key({ scopes: ["com.anthropic.sdk.typescript"] })), "anthropic");
    assert.equal(frameworkOfKey(key({ scopes: ["vercel-ai-gateway"] })), "vercel-ai");
    assert.equal(frameworkOfKey(key({ scopes: ["ai-sdk"] })), "vercel-ai");
    assert.equal(frameworkOfKey(key({ scopes: ["openai-sdk"] })), null);
    assert.equal(frameworkOfKey(key({ agentKey: "support", scopes: ["my-app"] })), null);
  });
});

describe("chooseLinks", () => {
  test("two agents with similar tools each get the key that matches them best", () => {
    const agents = [
      agent({ id: "a", name: "x", folder: "x", tools: ["search", "refund", "lookup"] }),
      agent({ id: "b", name: "y", folder: "y", tools: ["search", "refund", "escalate"] }),
    ];
    const keys = [
      key({ agentKey: "k1", tools: ["search", "refund", "escalate"] }),
      key({ agentKey: "k2", tools: ["search", "refund", "lookup"] }),
    ];
    assert.deepEqual(
      chooseLinks(agents, keys).links.map((link) => [link.codeAgentId, link.agentKey, link.source]),
      [
        ["a", "k2", "tools"],
        ["b", "k1", "tools"],
      ],
    );
  });

  test("no link under the threshold, and the unlinked agent says its best candidate", () => {
    const agents = [
      agent({ id: "a", name: "x", folder: "x", model: "gpt-5.1", tools: ["a", "b", "c"] }),
      agent({ id: "b", name: "y", folder: "y" }),
    ];
    const keys = [
      key({ agentKey: "k", models: ["gpt-5.1"], tools: ["a", "x", "y", "z"] }),
      key({ agentKey: "j" }),
    ];
    const { links, unlinked } = chooseLinks(agents, keys);
    assert.deepEqual(links, []);
    const a = unlinked.find((u) => u.codeAgentId === "a");
    assert.equal(a?.kind, "weak");
    assert.equal(a?.candidates[0]?.agentKey, "k");
  });

  test("a key a manual link holds is never chosen, and the agent says so", () => {
    const { links, unlinked } = chooseLinks(
      [agent()],
      [key({ agentKey: "support" })],
      new Set(["support"]),
    );
    assert.deepEqual(links, []);
    assert.equal(unlinked[0]?.kind, "no-keys");
  });

  test("an agent is not alone when another one is linked by hand", () => {
    const { links } = chooseLinks(
      [agent({ id: "r", name: "research", folder: "agents/research" })],
      [key({ agentKey: "papers" }), key({ agentKey: "support-agent" })],
      new Set(["papers"]),
      1,
    );
    assert.deepEqual(links, []);
  });

  test("no traces: unlinked with kind no-keys", () => {
    const { unlinked } = chooseLinks([agent()], []);
    assert.deepEqual(
      unlinked.map((u) => u.kind),
      ["no-keys"],
    );
  });

  // The research shapes (RAT-2202): the real Beluga project.
  test("single agent: Beluga's code agent links to claude by framework, not to its sub-agents", () => {
    const beluga = agent({
      id: "beluga",
      name: "beluga",
      folder: "",
      framework: "claude-agent-sdk",
      tools: ["send_chat", "beluga"],
    });
    const keys = [
      key({ agentKey: "claude", providers: ["anthropic"], scopes: ["beluga"] }),
      key({ agentKey: "codex", providers: ["openai"] }),
      ...["Explore", "Plan", "code-reviewer", "fork"].map((agentKey) =>
        key({ agentKey, providers: ["anthropic"], callers: ["claude"] }),
      ),
    ];
    const { links, unlinked } = chooseLinks([beluga], keys);
    assert.deepEqual(unlinked, []);
    assert.equal(links.length, 1);
    assert.equal(links[0].agentKey, "claude");
    assert.equal(links[0].source, "framework");
    assert.ok(links[0].score >= LINK_THRESHOLD);
    assert.deepEqual(
      links[0].reasons.map((reason) => reason.signal),
      ["framework", "provider", "only-agent"],
    );
  });

  test("no name: one code agent and one top-level key link, sub-agents aside", () => {
    const { links } = chooseLinks(
      [agent({ name: "x", folder: "src" })],
      [key({ agentKey: "api" }), key({ agentKey: "planner", callers: ["api"] })],
    );
    assert.deepEqual(
      links.map((link) => [link.agentKey, link.reasons.map((reason) => reason.signal)]),
      [["api", ["only-agent", "only-key"]]],
    );
  });

  test("no name, but the only key is of another framework: a conflict, not a link", () => {
    const { links, unlinked } = chooseLinks(
      [agent({ name: "x", folder: "src", framework: "claude-agent-sdk" })],
      [key({ agentKey: "api", scopes: ["openinference.instrumentation.openai_agents"] })],
    );
    assert.deepEqual(links, []);
    assert.equal(unlinked[0]?.kind, "conflict");
    assert.match(unlinked[0]?.text ?? "", /openai-agents/);
  });

  test("multi-agent: an orchestrator and its sub-agent each link by name and tools", () => {
    const agents = [
      agent({ id: "o", name: "orchestrator", folder: "agents/orchestrator" }),
      agent({ id: "r", name: "x", folder: "agents/y", tools: ["web_search", "fetch_page"] }),
    ];
    const keys = [
      key({ agentKey: "orchestrator" }),
      key({
        agentKey: "researcher",
        tools: ["web_search", "fetch_page"],
        callers: ["orchestrator"],
      }),
    ];
    assert.deepEqual(
      chooseLinks(agents, keys).links.map((link) => [link.codeAgentId, link.agentKey]),
      [
        ["o", "orchestrator"],
        ["r", "researcher"],
      ],
    );
  });

  test("multi-agent: two agents of the same framework and one claude key is a tie, said as such", () => {
    const agents = [
      agent({ id: "a", name: "x", folder: "x", framework: "claude-agent-sdk", tools: ["t"] }),
      agent({ id: "b", name: "y", folder: "y", framework: "claude-agent-sdk", tools: ["t"] }),
    ];
    const keys = [key({ agentKey: "claude", tools: ["t"] })];
    const { links, unlinked } = chooseLinks(agents, keys);
    assert.deepEqual(links, []);
    assert.deepEqual(
      unlinked.map((u) => [u.codeAgentId, u.kind]),
      [
        ["a", "tie"],
        ["b", "tie"],
      ],
    );
    assert.match(unlinked[0].text, /claude/);
  });

  test("one agent between two equal keys is a tie", () => {
    const { links, unlinked } = chooseLinks(
      [agent({ name: "x", folder: "x", tools: ["t"] })],
      [key({ agentKey: "k1", tools: ["t"] }), key({ agentKey: "k2", tools: ["t"] })],
    );
    assert.deepEqual(links, []);
    assert.equal(unlinked[0]?.kind, "tie");
    assert.match(unlinked[0]?.text ?? "", /k1.*k2/);
  });
});

// One test per shape of the RAT-2202 report: each links with no manual step.
describe("the customer shapes of the research", () => {
  const only = (a: CodeAgentProfile, keys: AgentKeyProfile[]) => {
    const { links, unlinked } = chooseLinks([a], keys);
    assert.deepEqual(unlinked, []);
    return links.map((link) => [link.agentKey, link.reasons.map((r) => r.signal)]);
  };

  test("A: a Vercel deploy whose service is named after the app", () => {
    const web = agent({
      name: "chat",
      folder: "app/api/chat",
      repository: "acme-labs/acme",
      framework: "vercel-ai",
      tools: ["search_docs"],
    });
    assert.deepEqual(
      only(web, [key({ agentKey: "acme", scopes: ["ai"], providers: ["vercel.ai-gateway"] })]),
      [["acme", ["repository", "framework", "only-agent", "only-key"]]],
    );
  });

  test("B: a versioned service whose agent key is service.name `<product>-assistant`", () => {
    const assistant = agent({
      name: "Assistant",
      folder: "src/mastra",
      repository: "acme-labs/acme",
      framework: "mastra",
    });
    const keys = [
      key({ agentKey: "acme-assistant", scopes: ["@mastra/otel-exporter"] }),
      key({ agentKey: "acme-indexer", scopes: ["acme-indexer"] }),
    ];
    const { links } = chooseLinks([assistant], keys);
    assert.deepEqual(
      links.map((link) => link.agentKey),
      ["acme-assistant"],
    );
  });

  test("C: an unversioned service whose scope is named after the app", () => {
    const svc = agent({ name: "main", folder: "", repository: "acme-labs/helpdesk" });
    assert.deepEqual(only(svc, [key({ agentKey: "helpdesk", scopes: ["helpdesk"] })]), [
      ["helpdesk", ["repository", "only-agent", "only-key"]],
    ]);
  });

  test("D: a desktop runtime with keys claude and codex, sub-agents under claude", () => {
    const beluga = agent({
      name: "beluga",
      folder: "",
      repository: "beluga-labs/beluga",
      framework: "claude-agent-sdk",
    });
    const subs = ["Explore", "Plan", "code-reviewer", "fork"];
    const [link] = chooseLinks(
      [beluga],
      [
        key({ agentKey: "claude", providers: ["anthropic"] }),
        key({ agentKey: "codex", providers: ["openai"] }),
        ...subs.map((agentKey) => key({ agentKey, callers: ["claude"] })),
      ],
    ).links;
    assert.equal(link.agentKey, "claude");
    assert.deepEqual(link.subAgents, subs.slice().sort());
  });

  test("E: 2 to 11 role keys under one code agent all follow its link", () => {
    const roles = Array.from({ length: 11 }, (_, i) => `role-${i + 1}`);
    const support = agent({ name: "support", folder: "agents/support", tools: ["lookup"] });
    const [link] = chooseLinks(
      [support],
      [
        key({ agentKey: "support", tools: ["lookup"] }),
        ...roles.map((agentKey) => key({ agentKey, tools: ["lookup"], callers: ["support"] })),
      ],
    ).links;
    assert.equal(link.agentKey, "support");
    assert.equal(link.subAgents.length, 11);
  });

  test("F: a voice agent with few tools links by name and framework", () => {
    const voice = agent({
      name: "receptionist",
      folder: "src/voice",
      repository: "acme-labs/acme-voice",
      framework: "mastra",
      model: "gpt-realtime",
    });
    const keys = [
      key({
        agentKey: "acme-voice",
        scopes: ["@mastra/otel-exporter"],
        models: ["gpt-4o-realtime-preview", "gpt-4o-mini-tts"],
      }),
      key({ agentKey: "acme-voice-worker", callers: ["acme-voice"] }),
    ];
    assert.deepEqual(only(voice, keys)[0]?.slice(0, 1), ["acme-voice"]);
  });
});

describe("the code-key signal", () => {
  test("an agent whose code sets the key links to it, with the file as the reason", () => {
    const pipeline = agent({
      id: "c1",
      name: "cluster_intents",
      folder: "web",
      agentKey: "cluster_intents",
      entryPoint: "web/src/intents/jobs.ts",
      framework: "vercel-ai",
    });
    const { score, source, reasons } = scorePair(
      pipeline,
      key({ agentKey: "cluster_intents" }),
      MANY,
    );
    assert.equal(source, "code-key");
    assert.equal(score, 1);
    assert.equal(
      reasons[0]?.text,
      'its code sets the agent key "cluster_intents" in web/src/intents/jobs.ts',
    );
    assert.equal(scorePair(pipeline, key({ agentKey: "intent_names" }), MANY).score, 0);
  });

  test("an agent whose code sets the key links to it over a framework conflict", () => {
    const pipeline = agent({
      id: "c1",
      name: "triage",
      agentKey: "triage",
      entryPoint: "web/triage.ts",
      framework: "vercel-ai",
    });
    const { links } = chooseLinks(
      [pipeline, agent({ id: "c2", name: "triage", folder: "triage", framework: "langgraph" })],
      [key({ agentKey: "triage", scopes: ["langgraph"] })],
    );
    assert.deepEqual(
      links.map((link) => [link.codeAgentId, link.source]),
      [["c1", "code-key"]],
    );
  });

  test("property: keyed agents of random pipelines each link to their own key, never a key twice", () => {
    let seed = 42;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const words = ["intent", "topic", "label", "draft", "fix", "names", "run", "eval", "agent"];
    const word = () => words[Math.floor(random() * words.length)];
    for (let round = 0; round < 200; round++) {
      const names = new Set<string>();
      const count = 1 + Math.floor(random() * 10);
      while (names.size < count) {
        const sep = ["_", "-", "."][Math.floor(random() * 3)];
        // One word, or words that share a stem once `agent` is dropped (`support`, `support_agent`).
        names.add(
          random() < 0.3
            ? word()
            : `${word()}${sep}${word()}${random() < 0.3 ? `${sep}${word()}` : ""}`,
        );
      }
      const all = [...names];
      const keys = all.map((agentKey, i) =>
        key({
          agentKey,
          callers: i > 0 && random() < 0.5 ? [all[Math.floor(random() * i)]] : [],
          scopes: random() < 0.5 ? ["ai"] : [],
        }),
      );
      const agents = all.map((agentKey, i) =>
        agent({
          id: `c${i}`,
          name: agentKey,
          folder: "web",
          agentKey,
          entryPoint: `web/src/${i}.ts`,
          framework: "vercel-ai",
        }),
      );
      // The app's folder agent, kept by a person's correction: it takes no key of a keyed agent.
      const folderAgent = agent({
        id: "folder",
        name: "web",
        folder: "web",
        framework: "vercel-ai",
      });
      const { links, unlinked } = chooseLinks([...agents, folderAgent], keys);
      assert.deepEqual(
        unlinked.map((u) => u.codeAgentId),
        ["folder"],
        all.join(" "),
      );
      assert.deepEqual(
        links.map((link) => [link.codeAgentId, link.agentKey, link.source]).sort(),
        agents.map((a) => [a.id, a.agentKey, "code-key"]).sort(),
        all.join(" "),
      );
      assert.equal(new Set(links.map((link) => link.agentKey)).size, links.length);
      for (const link of links) assert.deepEqual(link.subAgents, []);
    }
  });
});

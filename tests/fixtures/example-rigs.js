// Example rigs, copied from the specs that ship with @openrig/cli
// (daemon/specs/rigs), used as test fixtures. Content matches the shipped YAML; folded summaries
// lose only their trailing newline. agent_ref paths are kept exactly as
// shipped, so they are relative to those spec folders.
(function (root) {
  "use strict";

  const member = (id, agent, runtime, extra = {}) => ({
    id,
    agent_ref: `local:../../../agents/${agent}`,
    runtime,
    ...(extra.model ? { model: extra.model } : {}),
    profile: extra.profile || "default",
    cwd: ".",
    ...(extra.startup ? { startup: extra.startup } : {}),
  });

  const firstMove = (path) => ({ files: [{ path, delivery_hint: "send_text", required: true }] });
  const edge = (kind, from, to) => ({ kind, from, to });

  const EXAMPLE_RIGS = [
    {
      version: "0.2",
      name: "starter",
      summary:
        "A Claude Code builder and a Codex reviewer in your repository. Give the builder one bounded change; " +
        "follow the durable result and continue at the same address. See docs/reference/getting-started.md.",
      culture_file: "CULTURE.md",
      pods: [
        {
          id: "dev",
          label: "Project",
          members: [
            member("build", "development/implementer", "claude-code", { startup: firstMove("guidance/lead-first-move.md") }),
            member("review", "development/qa", "codex", { model: "gpt-6-astra" }),
          ],
          edges: [edge("delegates_to", "build", "review")],
        },
      ],
      edges: [],
    },
    {
      version: "0.2",
      name: "code-review",
      summary:
        "Dual independent reviewers with an orchestrator. Each reviewer analyzes the code independently, " +
        "then the orchestrator synthesizes their findings. Disagreements surface real issues.",
      pods: [
        { id: "orch", label: "Orchestration", members: [member("lead", "orchestration/orchestrator", "claude-code")], edges: [] },
        {
          id: "review",
          label: "Review Team",
          members: [
            member("r1", "review/independent-reviewer", "claude-code"),
            member("r2", "review/independent-reviewer", "codex"),
          ],
          edges: [],
        },
      ],
      edges: [edge("delegates_to", "orch.lead", "review.r1"), edge("delegates_to", "orch.lead", "review.r2")],
    },
    {
      version: "0.2",
      name: "research",
      summary:
        "Research topology with an orchestrator coordinating an analyst and a synthesizer. The analyst does " +
        "deep-dive investigation, the synthesizer consolidates findings into actionable summaries.",
      pods: [
        { id: "orch", label: "Orchestration", members: [member("lead", "orchestration/orchestrator", "claude-code")], edges: [] },
        {
          id: "research",
          label: "Research Pod",
          members: [member("analyst", "research/analyst", "claude-code"), member("synthesizer", "research/synthesizer", "codex")],
          edges: [],
        },
      ],
      edges: [edge("delegates_to", "orch.lead", "research.analyst"), edge("delegates_to", "orch.lead", "research.synthesizer")],
    },
    {
      version: "0.2",
      name: "pm",
      culture_file: "CULTURE.md",
      summary:
        "Product management rig with a PM lead running the 8-step feature flow (validate, context, requirements, " +
        "mockups, review, exec summary, handoff). Includes a researcher for competitive/regulatory/customer " +
        "intelligence and a coder for UI mockups and prototypes.",
      pods: [
        {
          id: "pm",
          label: "Product Management",
          members: [member("lead", "product-management/pm", "claude-code"), member("researcher", "research/analyst", "codex")],
          edges: [edge("delegates_to", "lead", "researcher"), edge("escalates_to", "researcher", "lead")],
        },
        { id: "dev", label: "Development Support", members: [member("build", "development/implementer", "claude-code")], edges: [] },
      ],
      edges: [
        edge("delegates_to", "pm.lead", "dev.build"),
        edge("can_observe", "dev.build", "pm.researcher"),
        edge("escalates_to", "dev.build", "pm.lead"),
      ],
    },
    {
      version: "0.2",
      name: "factory",
      culture_file: "CULTURE.md",
      summary:
        "A product factory with a lead, a PM advisor, build, QA, design, and two independent reviewers. " +
        "Bring ideas to the advisor; the lead runs the team.",
      pods: [
        {
          id: "orch",
          label: "Orchestration",
          members: [
            member("lead", "orchestration/orchestrator", "codex", { startup: firstMove("guidance/lead-first-move.md") }),
            member("advisor", "product-management/pm", "claude-code", {
              profile: "advisor",
              startup: firstMove("guidance/advisor-role.md"),
            }),
          ],
          edges: [edge("collaborates_with", "advisor", "lead")],
        },
        {
          id: "dev",
          label: "Development",
          members: [
            member("build", "development/implementer", "claude-code"),
            member("qa", "development/qa", "codex"),
            member("design", "design/product-designer", "claude-code"),
          ],
          edges: [edge("delegates_to", "build", "qa")],
        },
        {
          id: "review",
          label: "Review",
          members: [
            member("r1", "review/independent-reviewer", "claude-code"),
            member("r2", "review/independent-reviewer", "codex"),
          ],
          edges: [],
        },
      ],
      edges: [
        edge("delegates_to", "orch.lead", "dev.build"),
        edge("delegates_to", "orch.lead", "dev.design"),
        edge("delegates_to", "orch.lead", "review.r1"),
        edge("delegates_to", "orch.lead", "dev.qa"),
        edge("delegates_to", "orch.lead", "review.r2"),
        edge("can_observe", "review.r1", "dev.build"),
        edge("can_observe", "review.r1", "dev.design"),
        edge("can_observe", "review.r2", "dev.build"),
        edge("can_observe", "review.r2", "dev.qa"),
      ],
    },
    {
      version: "0.2",
      name: "kernel",
      summary:
        "Library preview of the default dual-runtime template, not the running kernel. " +
        "Automatic first boot selects the Claude-only, Codex-only or dual-runtime variant " +
        "from available authenticated runtimes. Check the current seats with " +
        "`rig ps --nodes --rig kernel`; the managed rig's spec shows its selected topology. " +
        "Class-of-one always-on rig: advisor pilots user intent, operator runs " +
        "OpenRig itself, queue worker classifies stream-to-queue substrate. " +
        "Auto-boots on first rig daemon start (V0.3.1 slice 05). On " +
        "subsequent daemon-restarts the rig record persists in SQLite and the " +
        "daemon's kernel-boot path short-circuits already-managed without " +
        "re-creating the rig. Member tmux sessions survive daemon-restart-only; " +
        "a HOST reboot drops tmux and the reconciler marks sessions detached, " +
        "at which point the operator pod owns the agent-restart workflow " +
        "through the current operator workflow. Dual-runtime variant; Claude Code + " +
        "Codex both authenticated.",
      culture_file: "culture/CULTURE.md",
      pods: [
        {
          id: "advisor",
          label: "Advisor",
          members: [{ id: "lead", agent_ref: "local:agents/advisor/lead", runtime: "claude-code", profile: "default", cwd: "." }],
        },
        {
          id: "operator",
          label: "Operator",
          members: [
            {
              id: "human",
              agent_ref: "builtin:terminal",
              runtime: "terminal",
              profile: "none",
              cwd: ".",
              startup: {
                actions: [
                  { type: "send_text", value: "rig tui", phase: "after_ready", applies_on: ["fresh_start"], idempotent: true },
                ],
              },
            },
            { id: "agent", agent_ref: "local:agents/operator/agent", runtime: "codex", profile: "default", cwd: "." },
          ],
          edges: [edge("collaborates_with", "agent", "human"), edge("escalates_to", "agent", "human")],
        },
        {
          id: "queue",
          label: "Queue",
          members: [{ id: "worker", agent_ref: "local:agents/queue/worker", runtime: "codex", profile: "default", cwd: "." }],
        },
      ],
      edges: [
        edge("delegates_to", "advisor.lead", "operator.agent"),
        edge("delegates_to", "advisor.lead", "queue.worker"),
        edge("escalates_to", "queue.worker", "advisor.lead"),
      ],
    },
  ];

  const api = { EXAMPLE_RIGS };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.RigExamples = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);

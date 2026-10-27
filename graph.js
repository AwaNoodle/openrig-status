// Pure graph logic for the agent linker. Every function returns a new graph
// and leaves its input untouched. Loads as a browser global (AgentGraph) and
// as a CommonJS module for the Node tests.
(function (root) {
  "use strict";

  const AGENT_TYPES = ["Planner", "Researcher", "Coder", "Reviewer", "Tester"];
  const MAX_NAME_LENGTH = 40;

  function createGraph() {
    return { agents: [], links: [], nextId: 1, typeCounts: {} };
  }

  function findAgent(graph, id) {
    return graph.agents.find((a) => a.id === id) || null;
  }

  // True when an agent other than exceptId already has this name, ignoring case.
  function nameTaken(graph, name, exceptId) {
    const wanted = name.toLowerCase();
    return graph.agents.some((a) => a.id !== exceptId && a.name.toLowerCase() === wanted);
  }

  function addAgent(graph, { type, x, y }) {
    if (!AGENT_TYPES.includes(type)) {
      throw new Error(`Unknown agent type: ${type}`);
    }
    // Skip numbers whose name is already taken, e.g. by a renamed agent.
    let count = (graph.typeCounts[type] || 0) + 1;
    while (nameTaken(graph, `${type} ${count}`, null)) count++;
    const agent = { id: `a${graph.nextId}`, type, name: `${type} ${count}`, x, y };
    return {
      graph: {
        ...graph,
        agents: [...graph.agents, agent],
        nextId: graph.nextId + 1,
        typeCounts: { ...graph.typeCounts, [type]: count },
      },
      agent,
    };
  }

  // Returns { graph, error }. On error the original graph comes back unchanged.
  // Names are trimmed and must be unique, ignoring case.
  function renameAgent(graph, id, rawName) {
    const fail = (error) => ({ graph, error });
    if (!findAgent(graph, id)) return fail("Agent not found");
    const name = String(rawName).trim();
    if (name === "") return fail("Name cannot be empty");
    if (name.length > MAX_NAME_LENGTH) return fail(`Name must be ${MAX_NAME_LENGTH} characters or fewer`);
    if (nameTaken(graph, name, id)) return fail(`Another agent is already called ${name}`);
    return {
      graph: { ...graph, agents: graph.agents.map((a) => (a.id === id ? { ...a, name } : a)) },
      error: null,
    };
  }

  function moveAgent(graph, id, x, y) {
    return {
      ...graph,
      agents: graph.agents.map((a) => (a.id === id ? { ...a, x, y } : a)),
    };
  }

  function removeAgent(graph, id) {
    return {
      ...graph,
      agents: graph.agents.filter((a) => a.id !== id),
      links: graph.links.filter((l) => l.from !== id && l.to !== id),
    };
  }

  function linkId(from, to) {
    return `${from}->${to}`;
  }

  // Returns { graph, link, error }. On error the original graph comes back unchanged.
  function addLink(graph, from, to) {
    const fail = (error) => ({ graph, link: null, error });
    const source = findAgent(graph, from);
    const target = findAgent(graph, to);
    if (!source || !target) return fail("Agent not found");
    if (from === to) return fail("An agent cannot link to itself");
    const id = linkId(from, to);
    if (graph.links.some((l) => l.id === id)) {
      return fail(`${source.name} is already linked to ${target.name}`);
    }
    const link = { id, from, to };
    return { graph: { ...graph, links: [...graph.links, link] }, link, error: null };
  }

  function removeLink(graph, id) {
    return { ...graph, links: graph.links.filter((l) => l.id !== id) };
  }

  // Picks a position for a new agent: the first spot, scanning top-left to
  // bottom-right, that keeps a gap from every existing agent. When the canvas
  // is full it falls back to a cascade that still stays inside the canvas.
  function findFreeSlot(graph, { width, height, nodeW, nodeH, margin = 40, gap = 20, step = 20 }) {
    const maxX = Math.max(0, width - nodeW);
    const maxY = Math.max(0, height - nodeH);
    const isFree = (x, y) =>
      graph.agents.every(
        (a) =>
          x + nodeW + gap <= a.x ||
          a.x + nodeW + gap <= x ||
          y + nodeH + gap <= a.y ||
          a.y + nodeH + gap <= y
      );

    for (let y = margin; y <= maxY; y += step) {
      for (let x = margin; x <= maxX; x += step) {
        if (isFree(x, y)) return { x, y };
      }
    }

    const offset = (graph.agents.length * step) % Math.max(1, Math.min(maxX, maxY) + 1);
    return { x: Math.min(maxX, offset), y: Math.min(maxY, offset) };
  }

  const api = {
    AGENT_TYPES,
    MAX_NAME_LENGTH,
    findFreeSlot,
    renameAgent,
    createGraph,
    findAgent,
    addAgent,
    moveAgent,
    removeAgent,
    addLink,
    removeLink,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.AgentGraph = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);

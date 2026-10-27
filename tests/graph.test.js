const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("../graph.js");

function withAgents(...types) {
  let g = G.createGraph();
  const ids = [];
  for (const type of types) {
    const res = G.addAgent(g, { type, x: 0, y: 0 });
    g = res.graph;
    ids.push(res.agent.id);
  }
  return { g, ids };
}

test("addAgent assigns unique ids and numbered names per type", () => {
  const { g } = withAgents("Coder", "Coder", "Reviewer");
  assert.deepEqual(
    g.agents.map((a) => [a.id, a.name]),
    [
      ["a1", "Coder 1"],
      ["a2", "Coder 2"],
      ["a3", "Reviewer 1"],
    ]
  );
});

test("addAgent rejects unknown types", () => {
  assert.throws(() => G.addAgent(G.createGraph(), { type: "Wizard", x: 0, y: 0 }), /Unknown agent type/);
});

test("names do not repeat after an agent is removed", () => {
  let { g, ids } = withAgents("Coder", "Coder");
  g = G.removeAgent(g, ids[0]);
  g = G.addAgent(g, { type: "Coder", x: 0, y: 0 }).graph;
  assert.deepEqual(g.agents.map((a) => a.name), ["Coder 2", "Coder 3"]);
});

test("operations do not mutate the input graph", () => {
  const { g, ids } = withAgents("Planner", "Coder");
  const before = JSON.stringify(g);
  G.addLink(g, ids[0], ids[1]);
  G.moveAgent(g, ids[0], 50, 50);
  G.removeAgent(g, ids[0]);
  assert.equal(JSON.stringify(g), before);
});

test("addLink creates a directed link", () => {
  const { g, ids } = withAgents("Planner", "Coder");
  const res = G.addLink(g, ids[0], ids[1]);
  assert.equal(res.error, null);
  assert.deepEqual(res.graph.links, [{ id: "a1->a2", from: "a1", to: "a2" }]);
});

test("the reverse direction is a separate link", () => {
  let { g, ids } = withAgents("Planner", "Coder");
  g = G.addLink(g, ids[0], ids[1]).graph;
  const res = G.addLink(g, ids[1], ids[0]);
  assert.equal(res.error, null);
  assert.equal(res.graph.links.length, 2);
});

test("addLink refuses self-links, duplicates and missing agents", () => {
  let { g, ids } = withAgents("Planner", "Coder");
  assert.match(G.addLink(g, ids[0], ids[0]).error, /itself/);
  g = G.addLink(g, ids[0], ids[1]).graph;
  const dup = G.addLink(g, ids[0], ids[1]);
  assert.match(dup.error, /already linked/);
  assert.equal(dup.graph, g);
  assert.match(G.addLink(g, ids[0], "nope").error, /not found/);
});

test("removeLink removes only that link", () => {
  let { g, ids } = withAgents("Planner", "Coder", "Reviewer");
  g = G.addLink(g, ids[0], ids[1]).graph;
  g = G.addLink(g, ids[1], ids[2]).graph;
  g = G.removeLink(g, "a1->a2");
  assert.deepEqual(g.links.map((l) => l.id), ["a2->a3"]);
});

test("removeAgent also removes its links", () => {
  let { g, ids } = withAgents("Planner", "Coder", "Reviewer");
  g = G.addLink(g, ids[0], ids[1]).graph;
  g = G.addLink(g, ids[1], ids[2]).graph;
  g = G.addLink(g, ids[0], ids[2]).graph;
  g = G.removeAgent(g, ids[1]);
  assert.deepEqual(g.agents.map((a) => a.id), ["a1", "a3"]);
  assert.deepEqual(g.links.map((l) => l.id), ["a1->a3"]);
});

test("moveAgent updates only that agent's position", () => {
  const { g, ids } = withAgents("Planner", "Coder");
  const moved = G.moveAgent(g, ids[1], 120, 80);
  assert.deepEqual(G.findAgent(moved, ids[1]), { ...G.findAgent(g, ids[1]), x: 120, y: 80 });
  assert.deepEqual(G.findAgent(moved, ids[0]), G.findAgent(g, ids[0]));
});

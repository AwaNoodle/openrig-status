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

const SLOT = { width: 840, height: 600, nodeW: 168, nodeH: 60 };

function overlaps(a, b) {
  return a.x < b.x + SLOT.nodeW && b.x < a.x + SLOT.nodeW && a.y < b.y + SLOT.nodeH && b.y < a.y + SLOT.nodeH;
}

function seeded() {
  let g = G.createGraph();
  for (const [type, x, y] of [
    ["Planner", 60, 80],
    ["Coder", 320, 40],
    ["Reviewer", 320, 180],
    ["Tester", 580, 110],
  ]) {
    g = G.addAgent(g, { type, x, y }).graph;
  }
  return g;
}

test("findFreeSlot uses the top-left slot on an empty canvas", () => {
  assert.deepEqual(G.findFreeSlot(G.createGraph(), SLOT), { x: 40, y: 40 });
});

test("findFreeSlot does not overlap the seeded agents (review finding 2)", () => {
  const g = seeded();
  const slot = G.findFreeSlot(g, SLOT);
  for (const agent of g.agents) {
    assert.equal(overlaps(slot, agent), false, `slot ${JSON.stringify(slot)} overlaps ${agent.name}`);
  }
});

test("repeated adds never overlap each other or existing agents while space remains", () => {
  let g = seeded();
  for (let i = 0; i < 6; i++) {
    const slot = G.findFreeSlot(g, SLOT);
    for (const agent of g.agents) {
      assert.equal(overlaps(slot, agent), false, `add ${i} at ${JSON.stringify(slot)} overlaps ${agent.name}`);
    }
    g = G.addAgent(g, { type: "Coder", ...slot }).graph;
  }
});

test("findFreeSlot stays inside the canvas when no free slot is left", () => {
  let g = G.createGraph();
  const tiny = { ...SLOT, width: 300, height: 200 };
  for (let i = 0; i < 10; i++) {
    const slot = G.findFreeSlot(g, tiny);
    assert.ok(slot.x >= 0 && slot.x + tiny.nodeW <= tiny.width, `x out of bounds: ${slot.x}`);
    assert.ok(slot.y >= 0 && slot.y + tiny.nodeH <= tiny.height, `y out of bounds: ${slot.y}`);
    g = G.addAgent(g, { type: "Coder", ...slot }).graph;
  }
});

test("renameAgent changes the name and trims whitespace", () => {
  const { g, ids } = withAgents("Planner", "Coder");
  const res = G.renameAgent(g, ids[1], "  Backend dev  ");
  assert.equal(res.error, null);
  assert.equal(G.findAgent(res.graph, ids[1]).name, "Backend dev");
  assert.equal(G.findAgent(res.graph, ids[0]).name, "Planner 1");
  assert.equal(G.findAgent(g, ids[1]).name, "Coder 1", "input graph is not mutated");
});

test("renameAgent refuses empty, too long and duplicate names", () => {
  const { g, ids } = withAgents("Planner", "Coder");
  for (const [name, pattern] of [
    ["   ", /empty/],
    ["x".repeat(G.MAX_NAME_LENGTH + 1), /characters or fewer/],
    ["planner 1", /already/],
  ]) {
    const res = G.renameAgent(g, ids[1], name);
    assert.match(res.error, pattern, `name ${JSON.stringify(name)}`);
    assert.equal(res.graph, g);
  }
});

test("renameAgent allows keeping the same name or changing its case", () => {
  const { g, ids } = withAgents("Coder");
  assert.equal(G.renameAgent(g, ids[0], "Coder 1").error, null);
  assert.equal(G.findAgent(G.renameAgent(g, ids[0], "coder 1").graph, ids[0]).name, "coder 1");
});

test("renameAgent reports a missing agent", () => {
  assert.match(G.renameAgent(G.createGraph(), "nope", "X").error, /not found/);
});

test("renamed agents keep their links", () => {
  let { g, ids } = withAgents("Planner", "Coder");
  g = G.addLink(g, ids[0], ids[1]).graph;
  g = G.renameAgent(g, ids[0], "Lead").graph;
  assert.deepEqual(g.links, [{ id: "a1->a2", from: "a1", to: "a2" }]);
});

test("addAgent skips a numbered name already taken by a rename (review finding)", () => {
  let { g, ids } = withAgents("Planner", "Coder");
  g = G.renameAgent(g, ids[0], "coder 2").graph;
  g = G.addAgent(g, { type: "Coder", x: 0, y: 0 }).graph;
  assert.deepEqual(g.agents.map((a) => a.name), ["coder 2", "Coder 1", "Coder 3"]);
  g = G.addAgent(g, { type: "Coder", x: 0, y: 0 }).graph;
  assert.equal(g.agents[3].name, "Coder 4");
});

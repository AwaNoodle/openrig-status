const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../public/rig-model.js");
const { EXAMPLE_RIGS } = require("./fixtures/example-rigs.js");

const example = (name) => JSON.parse(JSON.stringify(EXAMPLE_RIGS.find((r) => r.name === name)));

const member = (id, extra = {}) => ({ id, agent_ref: `local:agents/${id}`, runtime: "claude-code", profile: "default", cwd: ".", ...extra });

// dev pod (build, qa) and orch pod (lead), with the given pod-local and cross-pod edges.
function twoPodRig({ devEdges = [], edges = [] } = {}) {
  return {
    version: "0.2",
    name: "team",
    pods: [
      { id: "dev", label: "Dev", members: [member("build"), member("qa", { runtime: "codex" })], edges: devEdges },
      { id: "orch", label: "Orchestration", members: [member("lead")], edges: [] },
    ],
    edges,
  };
}

const edge = (kind, from, to) => ({ kind, from, to });

test("every example rig passes validation and can be drawn", () => {
  for (const rig of EXAMPLE_RIGS) {
    assert.deepEqual(M.validateRig(rig), [], rig.name);
    assert.equal(M.shapeProblem(rig), null, rig.name);
  }
});

test("lookups find pods and members by id", () => {
  const rig = twoPodRig();
  assert.equal(M.findPod(rig, "orch").label, "Orchestration");
  assert.equal(M.findPod(rig, "nope"), null);
  assert.equal(M.findMember(rig, "dev.qa").runtime, "codex");
  assert.equal(M.findMember(rig, "dev.nope"), null);
  assert.equal(M.findMember(rig, "nope.qa"), null);
  assert.deepEqual(M.splitQualified("dev.qa"), { podId: "dev", memberId: "qa" });
  assert.equal(M.qualify("dev", "qa"), "dev.qa");
});

test("listEdges qualifies pod-local edges and keeps cross-pod ones", () => {
  const rig = twoPodRig({
    devEdges: [edge("delegates_to", "build", "qa")],
    edges: [edge("delegates_to", "orch.lead", "dev.build")],
  });
  assert.deepEqual(M.listEdges(rig), [
    { key: "delegates_to:dev.build->dev.qa", kind: "delegates_to", from: "dev.build", to: "dev.qa", podId: "dev" },
    { key: "delegates_to:orch.lead->dev.build", kind: "delegates_to", from: "orch.lead", to: "dev.build", podId: null },
  ]);
  assert.deepEqual(M.validateRig(rig), []);
});

test("an empty pod is a hint, not a refusal (OpenRig accepts it)", () => {
  const rig = { version: "0.2", name: "r", pods: [{ id: "dev", label: "Dev", members: [], edges: [] }], edges: [] };
  assert.deepEqual(M.validateRig(rig), []);
  assert.deepEqual(M.rigHints(rig), ["Pod dev has no members yet"]);
  assert.deepEqual(M.rigHints(twoPodRig()), []);
});

test("validateRig reports a launch-order cycle from delegates_to and spawned_by", () => {
  const withEdges = (...devEdges) => twoPodRig({ devEdges });
  assert.deepEqual(M.validateRig(withEdges(edge("delegates_to", "build", "qa"), edge("escalates_to", "qa", "build"))), [], "escalates_to does not affect launch order");
  assert.deepEqual(M.validateRig(withEdges(edge("delegates_to", "build", "qa"), edge("spawned_by", "qa", "build"))), [], "qa spawned_by build: build first, no cycle");
  assert.deepEqual(M.validateRig(withEdges(edge("delegates_to", "build", "qa"), edge("spawned_by", "build", "qa"))), [
    "Launch order has a cycle: dev.build -> dev.qa -> dev.build",
  ]);
});

test("validateRig catches hand-edited problems", () => {
  const rig = example("kernel");
  rig.pods[1].members[0].profile = "default"; // breaks the terminal triple
  rig.pods[0].members[0].agent_ref = "agents/lead"; // missing prefix
  rig.pods[2].members[0].runtime = "gpt";
  rig.edges.push(edge("delegates_to", "queue.worker", "queue.nobody"));
  rig.edges.push(edge("can_observe", "operator.agent", "operator.human"));
  assert.deepEqual(M.validateRig(rig), [
    "advisor.lead: agent_ref must start with local: or path:",
    "operator.human: terminal members need runtime terminal, agent_ref builtin:terminal and profile none together",
    "queue.worker has unknown runtime gpt",
    "Cross-pod edge queue.worker -> queue.nobody points to a member that does not exist",
    "Cross-pod edge operator.agent -> operator.human stays inside one pod",
  ]);
});

test("validateRig flags ids, duplicates, missing fields, kinds and dangling pod edges", () => {
  const rig = twoPodRig({ devEdges: [edge("likes", "build", "qa"), edge("delegates_to", "build", "ghost")] });
  rig.pods[0].members.push(member("qa"));
  rig.pods[1].id = "bad.id";
  delete rig.pods[0].members[0].cwd;
  rig.pods[0].members[1].restore_policy = "sometimes";
  assert.deepEqual(M.validateRig(rig), [
    "dev.build is missing cwd",
    "dev.qa has unknown restore_policy sometimes",
    "Member id dev.qa is used twice",
    "Pod dev has an edge of unknown kind likes",
    "Pod dev has an edge build -> ghost to a member that does not exist",
    'Pod id "bad.id" is not valid',
  ]);
});

test("culture_file and startup paths must be safe relative paths, as OpenRig requires", () => {
  for (const bad of ["../outside.md", "docs/../../x.md", "/etc/CULTURE.md"]) {
    assert.ok(M.validateRig({ ...twoPodRig(), culture_file: bad }).some((p) => /culture_file/.test(p)), bad);
  }
  for (const good of ["CULTURE.md", "culture/CULTURE.md", "notes..md", "~/x.md"]) {
    assert.deepEqual(M.validateRig({ ...twoPodRig(), culture_file: good }), [], good);
  }
  const rig = example("starter");
  rig.pods[0].members[0].startup.files[0].path = "../guidance.md";
  assert.deepEqual(M.validateRig(rig), ["dev.build: startup file path ../guidance.md must be a relative path without .."]);
});

test("validateRig reports wrongly typed fields instead of throwing", () => {
  const cases = [
    [(r) => (r.pods[0].members[0].agent_ref = 123), /dev.build.*agent_ref/],
    [(r) => (r.pods[0].members[0].agent_ref = ["a"]), /dev.build.*agent_ref/],
    [(r) => (r.pods[0].members[0].startup = { files: { path: "x" } }), /dev.build.*startup files/],
    [(r) => (r.pods[0].members[0].startup = { files: [null] }), /dev.build.*startup file/],
    [(r) => (r.pods[0].members[0].cwd = 7), /dev.build.*cwd/],
    [(r) => (r.pods[0].members[0].restore_policy = 1), /restore_policy/],
    [(r) => (r.pods[0].label = 5), /Pod dev needs a label/],
    [(r) => (r.pods[0].edges = [{ kind: 3, from: "build", to: "review" }]), /unknown kind/],
    [(r) => (r.startup = "files"), /Rig.*startup/],
    [(r) => (r.culture_file = 9), /culture_file/],
    [(r) => (r.name = 4), /Rig name/],
  ];
  for (const [mutate, pattern] of cases) {
    const rig = example("starter");
    mutate(rig);
    let problems;
    assert.doesNotThrow(() => (problems = M.validateRig(rig)), String(mutate));
    assert.ok(problems.some((p) => pattern.test(p)), `${mutate}: ${JSON.stringify(problems)}`);
    assert.doesNotThrow(() => M.rigHints(rig));
  }
});

test("shapeProblem names what stops a file being drawn, and validateRig reports it", () => {
  assert.equal(M.shapeProblem({ name: "x" }), "The file has no pods list");
  assert.equal(M.shapeProblem({ pods: [{ label: "x" }] }), "Pod 1 has no id");
  assert.equal(M.shapeProblem({ pods: [{ id: "p" }] }), "Pod p has no members list");
  assert.equal(M.shapeProblem({ pods: [{ id: "p", members: ["build"] }] }), "Member 1 of pod p has no id");
  assert.equal(M.shapeProblem({ pods: [{ id: "p", members: [], edges: {} }] }), "Pod p edges is not a list");
  assert.equal(M.shapeProblem({ pods: [], edges: [{ kind: "delegates_to" }] }), "A cross-pod edge is missing from or to");
  assert.deepEqual(M.validateRig({ name: "x" }), ["The file has no pods list"]);
  assert.deepEqual(M.validateRig(null), ["The file has no pods list"]);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../rig-model.js");
const { EXAMPLE_RIGS } = require("../rig-examples.js");

const example = (name) => JSON.parse(JSON.stringify(EXAMPLE_RIGS.find((r) => r.name === name)));

function must({ rig, error }) {
  assert.equal(error, null);
  return rig;
}

function twoPodRig() {
  let rig = M.createRig("team");
  rig = must(M.addMember(rig, "dev", { id: "build" }));
  rig = must(M.addMember(rig, "dev", { id: "qa", runtime: "codex" }));
  rig = must(M.addPod(rig, { id: "orch", label: "Orchestration" }));
  rig = must(M.addMember(rig, "orch", { id: "lead" }));
  return rig;
}

test("every example rig passes validation", () => {
  for (const rig of EXAMPLE_RIGS) {
    assert.deepEqual(M.validateRig(rig), [], rig.name);
  }
});

test("a new rig has one empty pod, which OpenRig accepts", () => {
  const rig = M.createRig("my-rig");
  assert.equal(rig.version, "0.2");
  assert.deepEqual(rig.pods.map((p) => [p.id, p.members.length]), [["dev", 0]]);
  assert.deepEqual(M.validateRig(rig), []);
});

test("addMember fills the required fields, and the terminal triple for terminal members", () => {
  let rig = M.createRig("r");
  rig = must(M.addMember(rig, "dev", { id: "build" }));
  rig = must(M.addMember(rig, "dev", { id: "shell", runtime: "terminal" }));
  assert.deepEqual(rig.pods[0].members, [
    { id: "build", agent_ref: "local:agents/build", runtime: "claude-code", profile: "default", cwd: "." },
    { id: "shell", agent_ref: "builtin:terminal", runtime: "terminal", profile: "none", cwd: "." },
  ]);
});

test("ids with dots, @ or spaces and duplicate ids are refused", () => {
  const rig = twoPodRig();
  for (const id of ["a.b", "a@b", "a b", "", "-x"]) {
    assert.match(M.addMember(rig, "dev", { id }).error, /letters, digits/, `member ${id}`);
    assert.match(M.addPod(rig, { id, label: "x" }).error, /letters, digits/, `pod ${id}`);
  }
  assert.match(M.addMember(rig, "dev", { id: "build" }).error, /already has/);
  assert.match(M.addPod(rig, { id: "orch", label: "x" }).error, /already exists/);
  assert.equal(M.addMember(rig, "dev", { id: "build" }).rig, rig);
});

test("same-pod edges are stored on the pod, cross-pod edges on the rig", () => {
  let rig = twoPodRig();
  rig = must(M.addEdge(rig, "delegates_to", "dev.build", "dev.qa"));
  rig = must(M.addEdge(rig, "delegates_to", "orch.lead", "dev.build"));
  assert.deepEqual(M.findPod(rig, "dev").edges, [{ kind: "delegates_to", from: "build", to: "qa" }]);
  assert.deepEqual(rig.edges, [{ kind: "delegates_to", from: "orch.lead", to: "dev.build" }]);
  assert.deepEqual(
    M.listEdges(rig).map((e) => e.key),
    ["delegates_to:dev.build->dev.qa", "delegates_to:orch.lead->dev.build"]
  );
  assert.deepEqual(M.validateRig(rig), []);
});

test("addEdge refuses unknown kinds, self links, missing members and exact duplicates", () => {
  let rig = twoPodRig();
  assert.match(M.addEdge(rig, "likes", "dev.build", "dev.qa").error, /Unknown edge kind/);
  assert.match(M.addEdge(rig, "can_observe", "dev.build", "dev.build").error, /itself/);
  assert.match(M.addEdge(rig, "can_observe", "dev.build", "dev.nope").error, /not found/);
  rig = must(M.addEdge(rig, "can_observe", "dev.build", "dev.qa"));
  assert.match(M.addEdge(rig, "can_observe", "dev.build", "dev.qa").error, /already/);
  // A different kind between the same pair is a different edge.
  assert.equal(M.addEdge(rig, "delegates_to", "dev.build", "dev.qa").error, null);
});

test("renaming a member rewrites its pod-local and cross-pod edges", () => {
  let rig = twoPodRig();
  rig = must(M.addEdge(rig, "delegates_to", "dev.build", "dev.qa"));
  rig = must(M.addEdge(rig, "delegates_to", "orch.lead", "dev.build"));
  rig = must(M.updateMember(rig, "dev.build", { id: "impl" }));
  assert.deepEqual(M.findPod(rig, "dev").edges, [{ kind: "delegates_to", from: "impl", to: "qa" }]);
  assert.deepEqual(rig.edges, [{ kind: "delegates_to", from: "orch.lead", to: "dev.impl" }]);
  assert.deepEqual(M.validateRig(rig), []);
});

test("renaming a pod rewrites cross-pod edges", () => {
  let rig = twoPodRig();
  rig = must(M.addEdge(rig, "delegates_to", "orch.lead", "dev.build"));
  rig = must(M.updatePod(rig, "dev", { id: "build-pod", label: "Build" }));
  assert.deepEqual(rig.edges, [{ kind: "delegates_to", from: "orch.lead", to: "build-pod.build" }]);
  assert.equal(M.findPod(rig, "build-pod").label, "Build");
  assert.match(M.updatePod(rig, "orch", { id: "build-pod" }).error, /already exists/);
  assert.match(M.updatePod(rig, "orch", { label: " " }).error, /label/);
});

test("removing a member or a pod removes the edges that touch it", () => {
  let rig = twoPodRig();
  rig = must(M.addEdge(rig, "delegates_to", "dev.build", "dev.qa"));
  rig = must(M.addEdge(rig, "delegates_to", "orch.lead", "dev.build"));
  rig = must(M.addEdge(rig, "can_observe", "orch.lead", "dev.qa"));
  const noBuild = M.removeMember(rig, "dev.build");
  assert.deepEqual(M.listEdges(noBuild).map((e) => e.key), ["can_observe:orch.lead->dev.qa"]);
  const noOrch = M.removePod(rig, "orch");
  assert.deepEqual(M.listEdges(noOrch).map((e) => e.key), ["delegates_to:dev.build->dev.qa"]);
});

test("updateEdgeKind changes the kind and refuses one that already exists", () => {
  let rig = twoPodRig();
  rig = must(M.addEdge(rig, "delegates_to", "dev.build", "dev.qa"));
  rig = must(M.addEdge(rig, "can_observe", "dev.build", "dev.qa"));
  assert.match(M.updateEdgeKind(rig, "delegates_to:dev.build->dev.qa", "can_observe").error, /already/);
  rig = must(M.updateEdgeKind(rig, "delegates_to:dev.build->dev.qa", "escalates_to"));
  assert.deepEqual(M.listEdges(rig).map((e) => e.kind).sort(), ["can_observe", "escalates_to"]);
});

test("switching a member to and from terminal keeps the spec valid", () => {
  let rig = twoPodRig();
  rig = must(M.updateMember(rig, "dev.qa", { runtime: "terminal" }));
  assert.deepEqual(M.findMember(rig, "dev.qa"), {
    id: "qa",
    agent_ref: "builtin:terminal",
    runtime: "terminal",
    profile: "none",
    cwd: ".",
  });
  rig = must(M.updateMember(rig, "dev.qa", { runtime: "codex" }));
  assert.equal(M.findMember(rig, "dev.qa").agent_ref, "local:agents/qa");
  assert.equal(M.findMember(rig, "dev.qa").profile, "default");
  assert.deepEqual(M.validateRig(rig), []);
});

test("updateMember sets and clears optional fields, keeps unknown fields and key order", () => {
  let rig = example("starter");
  rig = must(M.updateMember(rig, "dev.build", { label: "Builder", model: "claude-opus-5-5", restore_policy: "relaunch_fresh" }));
  const build = M.findMember(rig, "dev.build");
  assert.deepEqual(Object.keys(build), ["id", "label", "agent_ref", "runtime", "model", "profile", "cwd", "restore_policy", "startup"]);
  assert.deepEqual(build.startup, example("starter").pods[0].members[0].startup);
  rig = must(M.updateMember(rig, "dev.build", { label: "", model: "" }));
  assert.equal("label" in M.findMember(rig, "dev.build"), false);
  assert.match(M.updateMember(rig, "dev.build", { cwd: "" }).error, /required/);
  assert.match(M.updateMember(rig, "dev.build", { restore_policy: "sometimes" }).error, /restore_policy/);
});

test("edits never mutate the input rig", () => {
  const rig = example("factory");
  const before = JSON.stringify(rig);
  M.addPod(rig, { id: "extra", label: "Extra" });
  M.addMember(rig, "dev", { id: "x" });
  M.updateMember(rig, "dev.build", { id: "impl", label: "L" });
  M.updatePod(rig, "dev", { id: "d2" });
  M.addEdge(rig, "can_observe", "dev.qa", "dev.design");
  M.removeEdge(rig, "delegates_to:orch.lead->dev.build");
  M.removeMember(rig, "dev.qa");
  M.removePod(rig, "review");
  M.updateRigInfo(rig, { name: "x", summary: "" });
  assert.equal(JSON.stringify(rig), before);
});

test("updateRigInfo validates the name and drops empty optional fields", () => {
  let rig = example("pm");
  assert.match(M.updateRigInfo(rig, { name: "has space" }).error, /Rig name/);
  rig = must(M.updateRigInfo(rig, { name: "pm-2", summary: "", culture_file: "" }));
  assert.equal(rig.name, "pm-2");
  assert.equal("summary" in rig, false);
  assert.equal("culture_file" in rig, false);
  rig = must(M.updateRigInfo(rig, { summary: "Hello" }));
  assert.deepEqual(Object.keys(rig), ["version", "name", "summary", "pods", "edges"]);
});

test("validateRig reports a launch-order cycle from delegates_to and spawned_by", () => {
  let rig = twoPodRig();
  rig = must(M.addEdge(rig, "delegates_to", "dev.build", "dev.qa"));
  rig = must(M.addEdge(rig, "escalates_to", "dev.qa", "dev.build"));
  assert.deepEqual(M.validateRig(rig), [], "escalates_to does not affect launch order");
  // qa spawned_by build means build launches first: still no cycle.
  rig = must(M.addEdge(rig, "spawned_by", "dev.qa", "dev.build"));
  assert.deepEqual(M.validateRig(rig), []);
  // build spawned_by qa means qa first, but build delegates_to qa means build first.
  rig = must(M.addEdge(rig, "spawned_by", "dev.build", "dev.qa"));
  assert.deepEqual(M.validateRig(rig), ["Launch order has a cycle: dev.build -> dev.qa -> dev.build"]);
});

test("validateRig catches hand-edited problems", () => {
  const rig = example("kernel");
  rig.pods[1].members[0].profile = "default"; // breaks the terminal triple
  rig.pods[0].members[0].agent_ref = "agents/lead"; // missing prefix
  rig.pods[2].members[0].runtime = "gpt";
  rig.edges.push({ kind: "delegates_to", from: "queue.worker", to: "queue.nobody" });
  rig.edges.push({ kind: "can_observe", from: "operator.agent", to: "operator.human" });
  assert.deepEqual(M.validateRig(rig), [
    "advisor.lead: agent_ref must start with local: or path:",
    "operator.human: terminal members need runtime terminal, agent_ref builtin:terminal and profile none together",
    "queue.worker has unknown runtime gpt",
    "Cross-pod edge queue.worker -> queue.nobody points to a member that does not exist",
    "Cross-pod edge operator.agent -> operator.human stays inside one pod",
  ]);
});

test("uniqueId appends a number when the id is taken", () => {
  assert.equal(M.uniqueId("member", []), "member");
  assert.equal(M.uniqueId("member", ["member", "member-2"]), "member-3");
});

test("ids are trimmed before the clash check, and the final id is returned (review findings 1, 5)", () => {
  let rig = twoPodRig();
  const pod = M.updatePod(rig, "dev", { id: " ops " });
  assert.equal(pod.error, null);
  assert.equal(pod.id, "ops");
  assert.ok(M.findPod(pod.rig, "ops"));
  const same = M.updatePod(rig, "dev", { id: "dev " });
  assert.equal(same.error, null, "whitespace-only change is not a clash");
  assert.equal(same.id, "dev");
  const member = M.updateMember(rig, "dev.build", { id: "build " });
  assert.equal(member.error, null);
  assert.equal(member.id, "build");
  assert.equal(M.updateMember(rig, "dev.build", { id: " impl" }).id, "impl");
});

test("culture_file must be a safe relative path (review finding 2)", () => {
  const rig = must(M.addMember(M.createRig("r"), "dev", { id: "build" }));
  for (const bad of ["../outside.md", "docs/../../x.md", "/etc/CULTURE.md"]) {
    assert.match(M.updateRigInfo(rig, { culture_file: bad }).error, /relative path/, bad);
    assert.ok(M.validateRig({ ...rig, culture_file: bad }).some((p) => /culture_file/.test(p)), bad);
  }
  assert.equal(M.updateRigInfo(rig, { culture_file: "culture/CULTURE.md" }).error, null);
  assert.equal(M.updateRigInfo(rig, { culture_file: "notes..md" }).error, null, "dots inside a name are fine");
});

test("startup file paths are checked as safe relative paths", () => {
  const rig = example("starter");
  rig.pods[0].members[0].startup.files[0].path = "../guidance.md";
  assert.deepEqual(M.validateRig(rig), ["dev.build: startup file path ../guidance.md must be a relative path without .."]);
});

test("an empty pod is a hint, not a refusal (review finding 3)", () => {
  const rig = M.createRig("r");
  assert.deepEqual(M.validateRig(rig), []);
  assert.deepEqual(M.rigHints(rig), ["Pod dev has no members yet"]);
  assert.deepEqual(M.rigHints(must(M.addMember(rig, "dev", { id: "a" }))), []);
});

test("culture_file accepts the same ~/ form OpenRig accepts (recheck note B)", () => {
  const rig = must(M.addMember(M.createRig("r"), "dev", { id: "build" }));
  assert.equal(M.updateRigInfo(rig, { culture_file: "~/x.md" }).error, null);
});

test("shapeProblem accepts every example and names what stops a file being drawn", () => {
  for (const rig of EXAMPLE_RIGS) assert.equal(M.shapeProblem(rig), null, rig.name);
  assert.equal(M.shapeProblem({ name: "x" }), "The file has no pods list");
  assert.equal(M.shapeProblem({ pods: [{ label: "x" }] }), "Pod 1 has no id");
  assert.equal(M.shapeProblem({ pods: [{ id: "p" }] }), "Pod p has no members list");
  assert.equal(M.shapeProblem({ pods: [{ id: "p", members: ["build"] }] }), "Member 1 of pod p has no id");
  assert.equal(M.shapeProblem({ pods: [{ id: "p", members: [], edges: {} }] }), "Pod p edges is not a list");
  assert.equal(M.shapeProblem({ pods: [], edges: [{ kind: "delegates_to" }] }), "A cross-pod edge is missing from or to");
});

test("validateRig reports wrongly typed fields instead of throwing (Docker review finding 1)", () => {
  const base = () => example("starter");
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
    const rig = base();
    mutate(rig);
    let problems;
    assert.doesNotThrow(() => (problems = M.validateRig(rig)), String(mutate));
    assert.ok(problems.some((p) => pattern.test(p)), `${mutate}: ${JSON.stringify(problems)}`);
    assert.doesNotThrow(() => M.rigHints(rig));
  }
});

// Read-only model for OpenRig rig specs (RigSpec 0.2, pod-aware): lookups,
// the list of links, and validation. Nothing here changes a rig.
// Rules follow docs/reference/rig-spec.md and edge-types.md in @openrig/cli.
(function (root) {
  "use strict";

  const EDGE_KINDS = ["delegates_to", "spawned_by", "can_observe", "collaborates_with", "escalates_to"];
  const RUNTIMES = ["claude-code", "codex", "pi", "omp", "terminal", "stub"];
  const RESTORE_POLICIES = ["resume_if_possible", "relaunch_fresh", "checkpoint_only"];

  // Pod and member ids: no dots (they separate pod.member) and no @ (it
  // separates the seat from the rig name in session addresses).
  const SEAT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
  const RIG_NAME = /^[A-Za-z0-9][A-Za-z0-9_.@-]*$/;

  // OpenRig file paths (culture_file, startup files) must be relative and
  // must not climb out with "..".
  function isSafeRelativePath(path) {
    if (typeof path !== "string" || path === "" || path.startsWith("/")) return false;
    return !path.split("/").includes("..");
  }

  // ---------- lookups ----------

  function qualify(podId, memberId) {
    return `${podId}.${memberId}`;
  }

  function splitQualified(qualified) {
    const dot = qualified.indexOf(".");
    return { podId: qualified.slice(0, dot), memberId: qualified.slice(dot + 1) };
  }

  function findPod(rig, podId) {
    return rig.pods.find((p) => p.id === podId) || null;
  }

  function findMember(rig, qualified) {
    const { podId, memberId } = splitQualified(qualified);
    const pod = findPod(rig, podId);
    return (pod && pod.members.find((m) => m.id === memberId)) || null;
  }

  function edgeKey(kind, from, to) {
    return `${kind}:${from}->${to}`;
  }

  // All edges with qualified endpoints. podId is set for pod-local edges.
  function listEdges(rig) {
    const result = [];
    for (const pod of rig.pods) {
      for (const e of pod.edges || []) {
        const from = qualify(pod.id, e.from);
        const to = qualify(pod.id, e.to);
        result.push({ key: edgeKey(e.kind, from, to), kind: e.kind, from, to, podId: pod.id });
      }
    }
    for (const e of rig.edges || []) {
      result.push({ key: edgeKey(e.kind, e.from, e.to), kind: e.kind, from: e.from, to: e.to, podId: null });
    }
    return result;
  }

  // ---------- validation ----------

  // Launch order: delegates_to launches source first; spawned_by launches
  // target first. OpenRig refuses a rig whose order has a cycle.
  function findLaunchCycle(rig) {
    const after = new Map(); // node -> nodes that must launch after it
    for (const e of listEdges(rig)) {
      if (e.kind !== "delegates_to" && e.kind !== "spawned_by") continue;
      const [first, second] = e.kind === "delegates_to" ? [e.from, e.to] : [e.to, e.from];
      if (!after.has(first)) after.set(first, []);
      after.get(first).push(second);
    }
    const state = new Map(); // undefined = unvisited, 1 = on stack, 2 = done
    const stack = [];
    const visit = (node) => {
      state.set(node, 1);
      stack.push(node);
      for (const nextNode of after.get(node) || []) {
        if (state.get(nextNode) === 1) return [...stack.slice(stack.indexOf(nextNode)), nextNode];
        if (!state.has(nextNode)) {
          const cycle = visit(nextNode);
          if (cycle) return cycle;
        }
      }
      stack.pop();
      state.set(node, 2);
      return null;
    };
    for (const node of after.keys()) {
      if (!state.has(node)) {
        const cycle = visit(node);
        if (cycle) return cycle;
      }
    }
    return null;
  }

  const isText = (v) => typeof v === "string" && v !== "";

  function checkStartupPaths(startup, where, problems) {
    if (startup === undefined) return;
    if (startup === null || typeof startup !== "object" || Array.isArray(startup)) {
      problems.push(`${where}: startup must be a mapping`);
      return;
    }
    if (startup.files === undefined) return;
    if (!Array.isArray(startup.files)) {
      problems.push(`${where}: startup files must be a list`);
      return;
    }
    for (const file of startup.files) {
      if (file === null || typeof file !== "object" || !isText(file.path)) {
        problems.push(`${where}: each startup file needs a path`);
      } else if (!isSafeRelativePath(file.path)) {
        problems.push(`${where}: startup file path ${file.path} must be a relative path without ..`);
      }
    }
  }

  // Rigs read from files can have any shape. Returns why a spec cannot be
  // drawn at all (no pods list, a pod without an id or members list, a member
  // without an id), or null when it can. Other problems come from validateRig.
  function shapeProblem(rig) {
    const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    if (!isObj(rig) || !Array.isArray(rig.pods)) return "The file has no pods list";
    for (const [i, pod] of rig.pods.entries()) {
      if (!isObj(pod) || typeof pod.id !== "string") return `Pod ${i + 1} has no id`;
      if (!Array.isArray(pod.members)) return `Pod ${pod.id} has no members list`;
      if ("edges" in pod && !Array.isArray(pod.edges)) return `Pod ${pod.id} edges is not a list`;
      for (const [j, m] of pod.members.entries()) {
        if (!isObj(m) || typeof m.id !== "string") return `Member ${j + 1} of pod ${pod.id} has no id`;
      }
      for (const e of pod.edges || []) if (!isObj(e)) return `Pod ${pod.id} has an edge that is not a mapping`;
    }
    if ("edges" in rig && !Array.isArray(rig.edges)) return "The rig's edges is not a list";
    for (const e of rig.edges || []) if (!isObj(e) || typeof e.from !== "string" || typeof e.to !== "string") return "A cross-pod edge is missing from or to";
    return null;
  }

  // Things OpenRig accepts but that are probably unfinished.
  function rigHints(rig) {
    return (rig.pods || [])
      .filter((p) => Array.isArray(p.members) && p.members.length === 0)
      .map((p) => `Pod ${p.id} has no members yet`);
  }

  // Never throws: rigs read from files can hold any value, and each wrong
  // one becomes a problem in the list.
  function validateRig(rig) {
    const shape = shapeProblem(rig);
    if (shape) return [shape];
    const problems = [];
    if (!isText(rig.version)) problems.push("version is required");
    if (!isText(rig.name) || !RIG_NAME.test(rig.name)) problems.push("Rig name is missing or uses characters OpenRig does not allow");
    if (!Array.isArray(rig.pods) || rig.pods.length === 0) problems.push("A rig needs at least one pod");
    if ("culture_file" in rig && !isSafeRelativePath(rig.culture_file)) {
      problems.push(`culture_file ${rig.culture_file} must be a relative path without ..`);
    }
    checkStartupPaths(rig.startup, "Rig", problems);

    const podIds = new Set();
    for (const pod of rig.pods || []) {
      if (!SEAT_ID.test(pod.id || "")) problems.push(`Pod id "${pod.id}" is not valid`);
      if (podIds.has(pod.id)) problems.push(`Pod id ${pod.id} is used twice`);
      podIds.add(pod.id);
      if (!isText(pod.label)) problems.push(`Pod ${pod.id} needs a label`);
      if (!Array.isArray(pod.members)) problems.push(`Pod ${pod.id} needs a members list`);
      checkStartupPaths(pod.startup, `Pod ${pod.id}`, problems);

      const memberIds = new Set();
      for (const m of pod.members || []) {
        const where = qualify(pod.id, m.id);
        if (!SEAT_ID.test(m.id || "")) problems.push(`Member id "${where}" is not valid`);
        if (memberIds.has(m.id)) problems.push(`Member id ${where} is used twice`);
        memberIds.add(m.id);
        for (const field of ["agent_ref", "profile", "runtime", "cwd"]) {
          if (m[field] === undefined || m[field] === null || m[field] === "") problems.push(`${where} is missing ${field}`);
          else if (typeof m[field] !== "string") problems.push(`${where}: ${field} must be text`);
        }
        if (m.runtime && !RUNTIMES.includes(m.runtime)) problems.push(`${where} has unknown runtime ${m.runtime}`);
        const terminalParts = [m.runtime === "terminal", m.agent_ref === "builtin:terminal", m.profile === "none"];
        if (terminalParts.some(Boolean) && !terminalParts.every(Boolean)) {
          problems.push(`${where}: terminal members need runtime terminal, agent_ref builtin:terminal and profile none together`);
        }
        if (isText(m.agent_ref) && m.agent_ref !== "builtin:terminal") {
          if (m.agent_ref.startsWith("local:")) {
            const path = m.agent_ref.slice("local:".length);
            if (path === "" || path.startsWith("/")) problems.push(`${where}: local: agent_ref must be a relative path`);
          } else if (m.agent_ref.startsWith("path:")) {
            if (!m.agent_ref.slice("path:".length).startsWith("/")) problems.push(`${where}: path: agent_ref must be absolute`);
          } else {
            problems.push(`${where}: agent_ref must start with local: or path:`);
          }
        }
        if (m.restore_policy !== undefined && !RESTORE_POLICIES.includes(m.restore_policy)) {
          problems.push(`${where} has unknown restore_policy ${m.restore_policy}`);
        }
        checkStartupPaths(m.startup, where, problems);
      }
      for (const e of pod.edges || []) {
        if (!EDGE_KINDS.includes(e.kind)) problems.push(`Pod ${pod.id} has an edge of unknown kind ${e.kind}`);
        if (!memberIds.has(e.from) || !memberIds.has(e.to)) {
          problems.push(`Pod ${pod.id} has an edge ${e.from} -> ${e.to} to a member that does not exist`);
        }
      }
    }
    for (const e of rig.edges || []) {
      if (!EDGE_KINDS.includes(e.kind)) problems.push(`Cross-pod edge of unknown kind ${e.kind}`);
      if (!findMember(rig, e.from) || !findMember(rig, e.to)) {
        problems.push(`Cross-pod edge ${e.from} -> ${e.to} points to a member that does not exist`);
      } else if (splitQualified(e.from).podId === splitQualified(e.to).podId) {
        problems.push(`Cross-pod edge ${e.from} -> ${e.to} stays inside one pod`);
      }
    }
    const cycle = findLaunchCycle(rig);
    if (cycle) problems.push(`Launch order has a cycle: ${cycle.join(" -> ")}`);
    return problems;
  }

  const api = {
    EDGE_KINDS,
    RUNTIMES,
    RESTORE_POLICIES,
    qualify,
    splitQualified,
    findPod,
    findMember,
    listEdges,
    findLaunchCycle,
    validateRig,
    rigHints,
    shapeProblem,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.RigModel = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);

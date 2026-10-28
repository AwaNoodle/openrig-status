// Pure model for OpenRig rig specs (RigSpec 0.2, pod-aware). The rig object
// is the spec itself, so fields this editor does not know (startup blocks,
// env, ...) are kept as they are. Every function returns a new rig and leaves
// its input untouched. Edits that can fail return { rig, error }; on error the
// original rig comes back unchanged.
// Rules follow docs/reference/rig-spec.md and edge-types.md in @openrig/cli.
(function (root) {
  "use strict";

  const EDGE_KINDS = ["delegates_to", "spawned_by", "can_observe", "collaborates_with", "escalates_to"];
  const RUNTIMES = ["claude-code", "codex", "pi", "omp", "terminal", "stub"];
  const RESTORE_POLICIES = ["resume_if_possible", "relaunch_fresh", "checkpoint_only"];
  const TERMINAL = { runtime: "terminal", agent_ref: "builtin:terminal", profile: "none" };

  // Pod and member ids: no dots (they separate pod.member) and no @ (it
  // separates the seat from the rig name in session addresses).
  const SEAT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
  const RIG_NAME = /^[A-Za-z0-9][A-Za-z0-9_.@-]*$/;

  const MEMBER_KEY_ORDER = ["id", "label", "agent_ref", "runtime", "model", "profile", "cwd", "restore_policy"];
  const OPTIONAL_MEMBER_FIELDS = ["label", "model", "restore_policy"];

  const clone = (value) => JSON.parse(JSON.stringify(value));

  // OpenRig file paths (culture_file, startup files) must be relative and
  // must not climb out with "..".
  function isSafeRelativePath(path) {
    if (typeof path !== "string" || path === "" || path.startsWith("/")) return false;
    return !path.split("/").includes("..");
  }
  const ok = (rig) => ({ rig, error: null });

  function createRig(name) {
    return {
      version: "0.2",
      name,
      pods: [{ id: "dev", label: "Development", members: [], edges: [] }],
      edges: [],
    };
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

  // First of base, base-2, base-3 ... not in taken.
  function uniqueId(base, taken) {
    if (!taken.includes(base)) return base;
    let n = 2;
    while (taken.includes(`${base}-${n}`)) n++;
    return `${base}-${n}`;
  }

  // ---------- rig ----------

  function updateRigInfo(rig, patch) {
    const next = clone(rig);
    if ("name" in patch) {
      const name = String(patch.name).trim();
      if (!RIG_NAME.test(name)) {
        return { rig, error: "Rig name must start with a letter or digit and use only letters, digits, - _ . @" };
      }
      next.name = name;
    }
    for (const field of ["summary", "culture_file"]) {
      if (field in patch) {
        const value = String(patch[field]).trim();
        if (field === "culture_file" && value !== "" && !isSafeRelativePath(value)) {
          return { rig, error: "Culture file must be a relative path inside the rig folder (no .. and not absolute)" };
        }
        if (value === "") delete next[field];
        else next[field] = value;
      }
    }
    return ok(orderRig(next));
  }

  function orderRig(rig) {
    const order = ["version", "name", "summary", "culture_file"];
    const result = {};
    for (const key of order) if (key in rig) result[key] = rig[key];
    for (const key of Object.keys(rig)) if (!(key in result) && key !== "pods" && key !== "edges") result[key] = rig[key];
    result.pods = rig.pods;
    result.edges = rig.edges || [];
    return result;
  }

  // ---------- pods ----------

  function checkSeatId(id, what) {
    if (!SEAT_ID.test(id)) {
      return `${what} id must start with a letter or digit and use only letters, digits, - and _ (no dots or @)`;
    }
    return null;
  }

  function addPod(rig, { id, label }) {
    const podId = String(id).trim();
    const error = checkSeatId(podId, "Pod");
    if (error) return { rig, error };
    if (findPod(rig, podId)) return { rig, error: `A pod called ${podId} already exists` };
    const podLabel = String(label || "").trim() || podId;
    const next = clone(rig);
    next.pods.push({ id: podId, label: podLabel, members: [], edges: [] });
    return ok(next);
  }

  function updatePod(rig, podId, patch) {
    const pod = findPod(rig, podId);
    if (!pod) return { rig, error: "Pod not found" };
    const next = clone(rig);
    const target = findPod(next, podId);

    if ("label" in patch) {
      const label = String(patch.label).trim();
      if (label === "") return { rig, error: "Pod label cannot be empty" };
      target.label = label;
    }
    if ("summary" in patch) {
      const summary = String(patch.summary).trim();
      if (summary === "") delete target.summary;
      else target.summary = summary;
    }
    const newPodId = "id" in patch ? String(patch.id).trim() : podId;
    if (newPodId !== podId) {
      const newId = newPodId;
      const error = checkSeatId(newId, "Pod");
      if (error) return { rig, error };
      if (findPod(rig, newId)) return { rig, error: `A pod called ${newId} already exists` };
      target.id = newId;
      const rename = (q) => (splitQualified(q).podId === podId ? qualify(newId, splitQualified(q).memberId) : q);
      next.edges = (next.edges || []).map((e) => ({ ...e, from: rename(e.from), to: rename(e.to) }));
    }
    return { rig: next, error: null, id: newPodId };
  }

  function removePod(rig, podId) {
    const next = clone(rig);
    next.pods = next.pods.filter((p) => p.id !== podId);
    next.edges = (next.edges || []).filter(
      (e) => splitQualified(e.from).podId !== podId && splitQualified(e.to).podId !== podId
    );
    return next;
  }

  // ---------- members ----------

  function orderMember(member) {
    const result = {};
    for (const key of MEMBER_KEY_ORDER) if (key in member) result[key] = member[key];
    for (const key of Object.keys(member)) if (!(key in result)) result[key] = member[key];
    return result;
  }

  function addMember(rig, podId, fields = {}) {
    const pod = findPod(rig, podId);
    if (!pod) return { rig, error: "Pod not found" };
    const id = String(fields.id || "").trim();
    const error = checkSeatId(id, "Member");
    if (error) return { rig, error };
    if (pod.members.some((m) => m.id === id)) return { rig, error: `${podId} already has a member called ${id}` };
    const runtime = fields.runtime || "claude-code";
    const member =
      runtime === "terminal"
        ? { id, ...TERMINAL, cwd: "." }
        : { id, agent_ref: `local:agents/${id}`, runtime, profile: "default", cwd: "." };
    const next = clone(rig);
    findPod(next, podId).members.push(orderMember(member));
    return ok(next);
  }

  function updateMember(rig, qualified, patch) {
    const { podId, memberId } = splitQualified(qualified);
    const existing = findMember(rig, qualified);
    if (!existing) return { rig, error: "Member not found" };
    const next = clone(rig);
    const pod = findPod(next, podId);
    const member = pod.members.find((m) => m.id === memberId);

    for (const field of ["agent_ref", "profile", "cwd"]) {
      if (field in patch) {
        const value = String(patch[field]).trim();
        if (value === "") return { rig, error: `${field} is required` };
        member[field] = value;
      }
    }
    for (const field of OPTIONAL_MEMBER_FIELDS) {
      if (field in patch) {
        const value = String(patch[field]).trim();
        if (value === "") delete member[field];
        else member[field] = value;
      }
    }
    if ("restore_policy" in member && !RESTORE_POLICIES.includes(member.restore_policy)) {
      return { rig, error: `restore_policy must be one of ${RESTORE_POLICIES.join(", ")}` };
    }
    if ("runtime" in patch && patch.runtime !== existing.runtime) {
      if (!RUNTIMES.includes(patch.runtime)) return { rig, error: `Unknown runtime ${patch.runtime}` };
      member.runtime = patch.runtime;
      if (patch.runtime === "terminal") {
        Object.assign(member, TERMINAL);
      } else if (existing.runtime === "terminal") {
        // Leaving terminal: replace the terminal-only values with agent defaults.
        if (member.agent_ref === TERMINAL.agent_ref) member.agent_ref = `local:agents/${memberId}`;
        if (member.profile === TERMINAL.profile) member.profile = "default";
      }
    }
    const newMemberId = "id" in patch ? String(patch.id).trim() : memberId;
    if (newMemberId !== memberId) {
      const newId = newMemberId;
      const error = checkSeatId(newId, "Member");
      if (error) return { rig, error };
      if (pod.members.some((m) => m.id === newId)) return { rig, error: `${podId} already has a member called ${newId}` };
      member.id = newId;
      pod.edges = (pod.edges || []).map((e) => ({
        ...e,
        from: e.from === memberId ? newId : e.from,
        to: e.to === memberId ? newId : e.to,
      }));
      const oldQ = qualify(podId, memberId);
      const newQ = qualify(podId, newId);
      next.edges = (next.edges || []).map((e) => ({
        ...e,
        from: e.from === oldQ ? newQ : e.from,
        to: e.to === oldQ ? newQ : e.to,
      }));
    }
    const index = pod.members.indexOf(member);
    pod.members[index] = orderMember(member);
    return { rig: next, error: null, id: newMemberId };
  }

  function removeMember(rig, qualified) {
    const { podId, memberId } = splitQualified(qualified);
    const next = clone(rig);
    const pod = findPod(next, podId);
    if (!pod) return next;
    pod.members = pod.members.filter((m) => m.id !== memberId);
    pod.edges = (pod.edges || []).filter((e) => e.from !== memberId && e.to !== memberId);
    next.edges = (next.edges || []).filter((e) => e.from !== qualified && e.to !== qualified);
    return next;
  }

  // ---------- edges ----------

  // Same-pod edges are stored on the pod with bare member ids; cross-pod
  // edges on the rig with pod.member ids, as the spec requires.
  function addEdge(rig, kind, from, to) {
    if (!EDGE_KINDS.includes(kind)) return { rig, error: `Unknown edge kind ${kind}` };
    if (!findMember(rig, from) || !findMember(rig, to)) return { rig, error: "Member not found" };
    if (from === to) return { rig, error: "A member cannot link to itself" };
    const key = edgeKey(kind, from, to);
    if (listEdges(rig).some((e) => e.key === key)) {
      return { rig, error: `${from} already ${kind} ${to}` };
    }
    const next = clone(rig);
    const a = splitQualified(from);
    const b = splitQualified(to);
    if (a.podId === b.podId) {
      const pod = findPod(next, a.podId);
      pod.edges = pod.edges || [];
      pod.edges.push({ kind, from: a.memberId, to: b.memberId });
    } else {
      next.edges = next.edges || [];
      next.edges.push({ kind, from, to });
    }
    return ok(next);
  }

  function removeEdge(rig, key) {
    const next = clone(rig);
    for (const pod of next.pods) {
      pod.edges = (pod.edges || []).filter(
        (e) => edgeKey(e.kind, qualify(pod.id, e.from), qualify(pod.id, e.to)) !== key
      );
    }
    next.edges = (next.edges || []).filter((e) => edgeKey(e.kind, e.from, e.to) !== key);
    return next;
  }

  function updateEdgeKind(rig, key, kind) {
    const edge = listEdges(rig).find((e) => e.key === key);
    if (!edge) return { rig, error: "Link not found" };
    if (edge.kind === kind) return ok(rig);
    const result = addEdge(removeEdge(rig, key), kind, edge.from, edge.to);
    return result.error ? { rig, error: result.error } : result;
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
    createRig,
    qualify,
    splitQualified,
    findPod,
    findMember,
    listEdges,
    uniqueId,
    updateRigInfo,
    addPod,
    updatePod,
    removePod,
    addMember,
    updateMember,
    removeMember,
    addEdge,
    removeEdge,
    updateEdgeKind,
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

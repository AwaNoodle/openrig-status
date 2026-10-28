// Rig editor UI. Spec rules live in rig-model.js, YAML in rig-yaml.js,
// geometry in rig-layout.js and saving in rig-storage.js; this file only
// draws and handles interaction.
(function () {
  "use strict";

  const M = window.RigModel;
  const Y = window.RigYaml;
  const L = window.RigLayout;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const LAST_RIG_KEY = "openrig-rig-editor.v1.last";
  const DRAG_THRESHOLD = 3;

  const KINDS = {
    delegates_to: { color: "#3b6ef5", dash: "", meaning: "gives work to (target launches after source)" },
    spawned_by: { color: "#8a5cf6", dash: "2 5", meaning: "was started by (target launches first)" },
    can_observe: { color: "#0e9f9e", dash: "8 5", meaning: "can watch the output of" },
    collaborates_with: { color: "#16a34a", dash: "", meaning: "works alongside" },
    escalates_to: { color: "#e08a00", dash: "10 4 2 4", meaning: "escalates decisions to" },
  };

  const RUNTIME_COLORS = {
    "claude-code": "#d97757",
    codex: "#1d2330",
    pi: "#8a5cf6",
    omp: "#0ea5a4",
    terminal: "#5f6878",
    stub: "#a0a7b4",
  };

  const $ = (id) => document.getElementById(id);
  const el = {
    rigList: $("rig-list"),
    newRig: $("new-rig"),
    duplicateRig: $("duplicate-rig"),
    deleteRig: $("delete-rig"),
    restoreExamples: $("restore-examples"),
    storageStatus: $("storage-status"),
    folderList: $("folder-list"),
    rigTitle: $("rig-title"),
    problemBadge: $("problem-badge"),
    addPod: $("add-pod"),
    linkKind: $("link-kind"),
    legend: $("legend"),
    canvas: $("canvas"),
    stage: $("stage"),
    markers: $("markers"),
    linkLayer: $("link-layer"),
    pending: $("pending-link"),
    pods: $("pods"),
    empty: $("empty"),
    toast: $("toast"),
    tabDetails: $("tab-details"),
    tabYaml: $("tab-yaml"),
    problems: $("problems"),
    panel: $("panel"),
  };

  function safeLocalStorage() {
    try {
      return window.localStorage;
    } catch (err) {
      return null;
    }
  }

  const storage = safeLocalStorage();
  const store = window.RigStorage.createStore({ storage, examples: window.RigExamples.EXAMPLE_RIGS });

  const state = {
    recordId: null,
    rig: null,
    layout: {},
    selected: null, // { kind: "pod" | "member" | "edge", id }
    linkFrom: null, // qualified member id while drawing a link
    linkKind: "delegates_to",
    tab: "details",
    drag: null,
    justDragged: false,
    lastPoint: null,
    // Rigs read from mounted folders (when served by server/server.js).
    folders: [],
    foldersError: null,
    // Set while a folder rig is open; folder rigs are view-only.
    folderView: null, // { folderId, path, label, shapeError }
  };

  const readOnly = () => state.folderView !== null;

  let toastTimer = null;

  // ---------- small helpers ----------

  function h(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  }

  function svg(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove("visible"), 2600);
  }

  function remember(id) {
    try {
      if (storage) storage.setItem(LAST_RIG_KEY, id);
    } catch (err) {
      // Remembering the last rig is a convenience only.
    }
  }

  function recall() {
    try {
      return storage ? storage.getItem(LAST_RIG_KEY) : null;
    } catch (err) {
      return null;
    }
  }

  function canvasWidth() {
    return el.canvas.clientWidth || 900;
  }

  function stagePoint(event) {
    const rect = el.stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function memberRectFor(qualified) {
    const { podId, memberId } = M.splitQualified(qualified);
    const pod = M.findPod(state.rig, podId);
    const index = pod.members.findIndex((m) => m.id === memberId);
    return L.memberRect(state.layout[podId], index);
  }

  function isSelected(kind, id) {
    return state.selected !== null && state.selected.kind === kind && state.selected.id === id;
  }

  function memberName(qualified) {
    const member = M.findMember(state.rig, qualified);
    return member && member.label ? `${member.label} (${qualified})` : qualified;
  }

  // ---------- saving ----------

  function openRig(id) {
    const record = id && store.get(id);
    state.selected = null;
    state.linkFrom = null;
    state.folderView = null;
    if (!record) {
      state.recordId = null;
      state.rig = null;
      state.layout = {};
      render();
      return;
    }
    state.recordId = record.id;
    state.rig = record.spec;
    state.layout = L.completeLayout(record.spec, record.layout, canvasWidth());
    if (JSON.stringify(state.layout) !== JSON.stringify(record.layout)) {
      store.save(record.id, { layout: state.layout });
    }
    remember(record.id);
    render();
    el.canvas.scrollTo(0, 0);
  }

  function folderKey(folderId, path) {
    return `folder:${folderId}:${path}`;
  }

  // Opens a rig from a mounted folder, view-only. Pod positions are laid
  // out fresh and kept only while it is open.
  function openFolderRig(folderId, path) {
    const folder = state.folders.find((f) => f.id === folderId);
    const entry = folder && folder.rigs.find((r) => r.path === path);
    if (!entry) return;
    state.selected = null;
    state.linkFrom = null;
    state.recordId = null;
    const shapeError = M.shapeProblem(entry.spec);
    state.folderView = { folderId, path, label: folder.label, shapeError };
    state.rig = entry.spec;
    state.layout = shapeError ? {} : L.completeLayout(entry.spec, {}, canvasWidth());
    remember(folderKey(folderId, path));
    render();
    el.canvas.scrollTo(0, 0);
  }

  function loadFolders() {
    // Opened as a file (no server) there are no folders to load.
    if (!/^https?:$/.test(window.location.protocol) || typeof window.fetch !== "function") return Promise.resolve();
    return window
      .fetch("api/rigs", { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        state.folders = Array.isArray(data.folders) ? data.folders : [];
        state.foldersError = null;
      })
      .catch((err) => {
        state.folders = [];
        state.foldersError = `Could not load rigs from folders (${err.message})`;
      });
  }

  function commit(rig, layout) {
    if (readOnly()) return render();
    state.rig = rig;
    if (layout) state.layout = layout;
    store.save(state.recordId, { spec: state.rig, layout: state.layout });
    render();
  }

  // Applies a model result. On error, says why and redraws so forms show the
  // saved values again.
  function apply(result, then) {
    if (result.error) {
      showToast(result.error);
      render();
      return false;
    }
    commit(result.rig);
    if (then) then();
    return true;
  }

  // ---------- rig actions ----------

  function rigNames() {
    return store.list().map((r) => r.spec.name);
  }

  function newRig() {
    const record = store.create(M.createRig(M.uniqueId("new-rig", rigNames())));
    openRig(record.id);
    showToast("New rig created. Add members to its pod, or add more pods.");
    focusField("rig-name");
  }

  function duplicateRig() {
    if (readOnly()) return copyFolderRig();
    const record = state.recordId && store.get(state.recordId);
    if (!record) return;
    const spec = { ...record.spec, name: M.uniqueId(`${record.spec.name}-copy`, rigNames()) };
    const copy = store.create(spec, record.layout);
    openRig(copy.id);
    showToast(`Created ${spec.name}`);
  }

  // Saves the open folder rig in the browser, where it can be edited.
  function copyFolderRig() {
    if (!state.folderView || state.folderView.shapeError) return;
    const names = rigNames();
    const own = state.rig.name;
    const usable = typeof own === "string" && !M.updateRigInfo(M.createRig("x"), { name: own }).error;
    const name = !usable ? M.uniqueId("imported-rig", names) : names.includes(own) ? M.uniqueId(`${own}-copy`, names) : own;
    const copy = store.create({ ...state.rig, name }, state.layout);
    openRig(copy.id);
    showToast(`Saved an editable copy as ${name} in this browser`);
  }

  function deleteRig() {
    if (!state.rig || readOnly()) return;
    if (!window.confirm(`Delete the rig "${state.rig.name}" from this browser? This cannot be undone.`)) return;
    store.remove(state.recordId);
    const next = store.list()[0];
    openRig(next ? next.id : null);
  }

  function restoreExamples() {
    const added = store.restoreExamples();
    showToast(added ? `Added ${added} example rig${added === 1 ? "" : "s"}` : "All example rigs are already in the list");
    if (!state.rig) {
      const first = store.list()[0];
      if (first) openRig(first.id);
    } else {
      render();
    }
  }

  function renameRig(name) {
    const trimmed = String(name).trim();
    if (store.nameTaken(trimmed, state.recordId)) {
      showToast(`Another rig is already called ${trimmed}`);
      render();
      return;
    }
    apply(M.updateRigInfo(state.rig, { name: trimmed }));
  }

  // ---------- pod actions ----------

  function addPod() {
    if (!state.rig) return;
    const id = M.uniqueId("pod", state.rig.pods.map((p) => p.id));
    const result = M.addPod(state.rig, { id, label: "New pod" });
    if (result.error) return showToast(result.error);
    const taken = state.rig.pods.map((p) => ({ ...state.layout[p.id], ...L.podSize(p) }));
    const slot = L.findFreeSlot(taken, L.podSize(M.findPod(result.rig, id)), { width: canvasWidth() });
    state.selected = { kind: "pod", id };
    state.tab = "details";
    commit(result.rig, { ...state.layout, [id]: slot });
    focusField("pod-label");
  }

  function updatePod(podId, patch) {
    if (!M.findPod(state.rig, podId)) return;
    const result = M.updatePod(state.rig, podId, patch);
    if (result.error) return apply(result);
    // The model trims ids, so use the id it returns, not the raw input.
    let layout = state.layout;
    if (result.id !== podId) {
      layout = { ...state.layout, [result.id]: state.layout[podId] };
      delete layout[podId];
      if (isSelected("pod", podId)) state.selected = { kind: "pod", id: result.id };
    }
    commit(result.rig, layout);
  }

  function deletePod(podId) {
    const pod = M.findPod(state.rig, podId);
    if (!pod) return;
    const what = pod.members.length ? ` and its ${pod.members.length} member${pod.members.length === 1 ? "" : "s"}` : "";
    if (!window.confirm(`Delete pod ${pod.label} (${pod.id})${what}?`)) return;
    const layout = { ...state.layout };
    delete layout[podId];
    state.selected = null;
    commit(M.removePod(state.rig, podId), layout);
  }

  // ---------- member actions ----------

  function addMember(podId) {
    const pod = M.findPod(state.rig, podId);
    const id = M.uniqueId("member", pod.members.map((m) => m.id));
    apply(M.addMember(state.rig, podId, { id }), () => {
      state.selected = { kind: "member", id: M.qualify(podId, id) };
      render();
      focusField("member-id");
    });
  }

  function updateMember(qualified, patch) {
    if (!M.findMember(state.rig, qualified)) return;
    const result = M.updateMember(state.rig, qualified, patch);
    if (result.error) return apply(result);
    // Move the selection before redrawing, or the redraw drops the old id.
    if (isSelected("member", qualified)) {
      state.selected = { kind: "member", id: M.qualify(M.splitQualified(qualified).podId, result.id) };
    }
    commit(result.rig);
  }

  function deleteMember(qualified) {
    state.selected = null;
    commit(M.removeMember(state.rig, qualified));
  }

  // ---------- link actions ----------

  function startLinking(qualified) {
    if (readOnly()) return;
    state.linkFrom = qualified;
    state.selected = null;
    render();
    showToast(`Adding a ${state.linkKind} link from ${qualified}: click the target member (Esc to cancel)`);
  }

  function cancelLinking() {
    if (state.linkFrom === null) return;
    state.linkFrom = null;
    showToast("Linking cancelled");
    render();
  }

  function completeLink(target) {
    const from = state.linkFrom;
    state.linkFrom = null;
    const result = M.addEdge(state.rig, state.linkKind, from, target);
    if (result.error) {
      showToast(result.error);
      render();
      return;
    }
    const key = M.listEdges(result.rig).find((e) => e.kind === state.linkKind && e.from === from && e.to === target).key;
    state.selected = { kind: "edge", id: key };
    state.tab = "details";
    commit(result.rig);
    showToast(`Added ${from} ${state.linkKind} ${target}`);
  }

  function onMemberActivate(qualified) {
    if (state.linkFrom === qualified) cancelLinking();
    else if (state.linkFrom !== null) completeLink(qualified);
    else select("member", qualified);
  }

  function select(kind, id) {
    state.selected = { kind, id };
    state.tab = "details";
    render();
  }

  function clearSelection() {
    state.selected = null;
    render();
  }

  function deleteSelected() {
    const sel = state.selected;
    if (!sel || !state.rig || readOnly()) return;
    if (sel.kind === "member") deleteMember(sel.id);
    else if (sel.kind === "edge") {
      state.selected = null;
      commit(M.removeEdge(state.rig, sel.id));
    } else if (sel.kind === "pod") deletePod(sel.id);
  }

  // ---------- rendering: sidebar and toolbar ----------

  function renderSidebar() {
    el.rigList.replaceChildren();
    for (const record of store.list()) {
      const members = record.spec.pods.reduce((n, p) => n + p.members.length, 0);
      const pods = record.spec.pods.length;
      el.rigList.append(
        h(
          "li",
          {},
          h(
            "button",
            {
              type: "button",
              class: record.id === state.recordId ? "active" : "",
              "aria-current": record.id === state.recordId ? "true" : null,
              onclick: () => openRig(record.id),
            },
            record.spec.name,
            h("span", { class: "rig-meta", text: `${pods} pod${pods === 1 ? "" : "s"}, ${members} member${members === 1 ? "" : "s"}` })
          )
        )
      );
    }
    el.duplicateRig.disabled = !state.rig || Boolean(state.folderView && state.folderView.shapeError);
    el.duplicateRig.textContent = readOnly() ? "Copy" : "Duplicate";
    el.duplicateRig.title = readOnly() ? "Save an editable copy in this browser" : "Duplicate this rig";
    el.deleteRig.disabled = !state.rig || readOnly();
    renderFolders();

    const { persistent, recovered } = store.status;
    el.storageStatus.className = "storage-status" + (persistent && !recovered ? "" : " warning");
    if (!persistent) {
      el.storageStatus.textContent = "This browser is not letting the page save. Changes last until you close the tab.";
    } else if (recovered) {
      el.storageStatus.textContent =
        "Saved rigs could not be read, so the examples were loaded. The old data is kept under a backup key.";
    } else {
      el.storageStatus.textContent = "Saved in this browser only.";
    }
  }

  function renderFolders() {
    el.folderList.replaceChildren();
    if (state.foldersError) {
      el.folderList.append(h("p", { class: "storage-status warning", text: state.foldersError }));
    }
    for (const folder of state.folders) {
      const section = h("section", { class: "folder" }, h("h2", { text: folder.label }));
      if (folder.error) {
        section.append(h("p", { class: "storage-status warning", text: folder.error }));
      } else if (folder.rigs.length === 0 && folder.errors.length === 0) {
        section.append(h("p", { class: "note", text: "No rig specs found." }));
      }
      const list = h("ul", { class: "rig-list" });
      for (const entry of folder.rigs) {
        const active = state.folderView && state.folderView.folderId === folder.id && state.folderView.path === entry.path;
        const name = entry.spec && typeof entry.spec.name === "string" ? entry.spec.name : "(no name)";
        list.append(
          h(
            "li",
            {},
            h(
              "button",
              {
                type: "button",
                class: active ? "active" : "",
                "aria-current": active ? "true" : null,
                title: entry.path,
                onclick: () => openFolderRig(folder.id, entry.path),
              },
              name,
              h("span", { class: "rig-meta", text: entry.path })
            )
          )
        );
      }
      section.append(list);
      if (folder.errors.length) {
        section.append(h("ul", { class: "folder-errors" }, folder.errors.map((e) => h("li", { text: `${e.path}: ${e.error}` }))));
      }
      if (folder.truncated) {
        section.append(h("p", { class: "note", text: "Stopped after the first 2000 YAML files." }));
      }
      el.folderList.append(section);
    }
  }

  function renderToolbar(problems) {
    el.addPod.disabled = !state.rig || readOnly();
    el.linkKind.disabled = readOnly();
    el.rigTitle.textContent = state.rig ? `${typeof state.rig.name === "string" ? state.rig.name : "(no name)"}${readOnly() ? " (view only)" : ""}` : "No rig open";
    if (!state.rig) {
      el.problemBadge.textContent = "";
      el.problemBadge.className = "badge";
    } else if (state.folderView && state.folderView.shapeError) {
      el.problemBadge.textContent = "Cannot draw";
      el.problemBadge.className = "badge bad";
    } else if (problems.length === 0) {
      el.problemBadge.textContent = "Valid spec";
      el.problemBadge.className = "badge ok";
    } else {
      el.problemBadge.textContent = `${problems.length} problem${problems.length === 1 ? "" : "s"}`;
      el.problemBadge.className = "badge bad";
    }
  }

  // ---------- rendering: canvas ----------

  function renderMarkers() {
    for (const [kind, style] of Object.entries(KINDS)) {
      const marker = svg("marker", {
        id: `arrow-${kind}`,
        viewBox: "0 0 10 10",
        refX: "9",
        refY: "5",
        markerWidth: "7",
        markerHeight: "7",
        orient: "auto-start-reverse",
      });
      marker.append(svg("path", { d: "M 0 0 L 10 5 L 0 10 z", fill: style.color }));
      el.markers.append(marker);
    }
  }

  function renderCanvas() {
    el.canvas.classList.toggle("linking", state.linkFrom !== null);
    el.pods.replaceChildren();
    if (!state.rig) {
      el.empty.hidden = false;
      el.empty.textContent = "No rig open. Create one or restore the examples on the left.";
      el.linkLayer.replaceChildren();
      return;
    }
    if (state.folderView && state.folderView.shapeError) {
      el.empty.hidden = false;
      el.empty.textContent = `This file cannot be drawn: ${state.folderView.shapeError}.`;
      el.linkLayer.replaceChildren();
      return;
    }
    el.empty.hidden = true;
    let maxX = 0;
    let maxY = 0;
    for (const pod of state.rig.pods) {
      const pos = state.layout[pod.id];
      const size = L.podSize(pod);
      maxX = Math.max(maxX, pos.x + size.w);
      maxY = Math.max(maxY, pos.y + size.h);
      el.pods.append(createPodEl(pod, pos, size));
    }
    el.stage.style.width = `${maxX + 80}px`;
    el.stage.style.height = `${maxY + 80}px`;
    renderLinks();
    renderPending();
  }

  function createPodEl(pod, pos, size) {
    const node = h("div", {
      class: "pod" + (isSelected("pod", pod.id) ? " selected" : ""),
      "data-pod": pod.id,
    });
    node.style.left = `${pos.x}px`;
    node.style.top = `${pos.y}px`;
    node.style.width = `${size.w}px`;
    node.style.height = `${size.h}px`;
    // Clicking the pod's empty area selects the pod.
    node.addEventListener("click", (event) => {
      if (event.target !== node && !event.target.classList.contains("pod-empty")) return;
      if (state.linkFrom !== null) cancelLinking();
      else select("pod", pod.id);
    });

    const header = h("div", { class: "pod-header", title: "Drag to move. Click to edit this pod." }, h("strong", { text: pod.label }), h("span", { class: "pod-id", text: pod.id }));
    header.addEventListener("pointerdown", (event) => onPodPointerDown(event, pod.id, node));
    header.addEventListener("pointermove", onPodPointerMove);
    header.addEventListener("pointerup", onPodPointerUp);
    header.addEventListener("pointercancel", onPodPointerUp);
    header.addEventListener("click", () => {
      if (state.justDragged) {
        state.justDragged = false;
        return;
      }
      if (state.linkFrom !== null) cancelLinking();
      else select("pod", pod.id);
    });
    node.append(header);

    if (pod.members.length === 0) {
      node.append(h("div", { class: "pod-empty", text: "No members yet" }));
    }
    pod.members.forEach((member, index) => {
      const qualified = M.qualify(pod.id, member.id);
      const rect = L.memberRect(pos, index);
      const memberEl = h(
        "div",
        {
          class:
            "member" + (isSelected("member", qualified) ? " selected" : "") + (state.linkFrom === qualified ? " link-source" : ""),
          title: `${qualified} · ${member.runtime} · ${member.agent_ref}`,
          onclick: (event) => {
            event.stopPropagation();
            onMemberActivate(qualified);
          },
          ondblclick: (event) => {
            if (event.target.closest(".port")) return;
            select("member", qualified);
            focusField("member-id");
          },
        },
        h("div", { class: "member-name", text: member.label || member.id }),
        h("div", { class: "member-sub", text: `${member.label ? member.id + " · " : ""}${member.runtime}${member.model ? " · " + member.model : ""}` }),
        readOnly()
          ? null
          : h("button", {
          type: "button",
          class: "port",
          "aria-label": `Add a link from ${qualified}`,
          title: "Click, then click another member to link",
          onclick: (event) => {
            event.stopPropagation();
            if (state.linkFrom === qualified) cancelLinking();
            else if (state.linkFrom !== null) completeLink(qualified);
            else startLinking(qualified);
          },
        })
      );
      memberEl.style.setProperty("--runtime-color", RUNTIME_COLORS[member.runtime] || "#a0a7b4");
      memberEl.style.left = `${rect.x - pos.x}px`;
      memberEl.style.top = `${rect.y - pos.y}px`;
      memberEl.style.width = `${rect.w}px`;
      memberEl.style.height = `${rect.h}px`;
      node.append(memberEl);
    });
    return node;
  }

  // Curve between two member boxes. Members stacked in one pod get a loop
  // out to the right; others go side to side. `offset` separates links that
  // share the same two members.
  function edgeGeometry(a, b, offset) {
    const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
    const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    let p1;
    let p2;
    let c1;
    let c2;
    if (Math.abs(ac.x - bc.x) < a.w / 2) {
      const bulge = 46 + Math.abs(offset) * 1.6;
      p1 = { x: a.x + a.w, y: ac.y + offset / 4 };
      p2 = { x: b.x + b.w, y: bc.y + offset / 4 };
      c1 = { x: p1.x + bulge, y: p1.y };
      c2 = { x: p2.x + bulge, y: p2.y };
    } else {
      const forward = bc.x > ac.x;
      p1 = { x: forward ? a.x + a.w : a.x, y: ac.y };
      p2 = { x: forward ? b.x : b.x + b.w, y: bc.y };
      const dx = Math.max(40, Math.abs(p2.x - p1.x) / 2) * (forward ? 1 : -1);
      c1 = { x: p1.x + dx, y: p1.y + offset };
      c2 = { x: p2.x - dx, y: p2.y + offset };
    }
    const mid = {
      x: (p1.x + 3 * c1.x + 3 * c2.x + p2.x) / 8,
      y: (p1.y + 3 * c1.y + 3 * c2.y + p2.y) / 8,
    };
    return { d: `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p2.x} ${p2.y}`, mid };
  }

  function renderLinks() {
    el.linkLayer.replaceChildren();
    if (!state.rig) return;
    // Folder files can have links to members that do not exist; those are
    // listed as problems and not drawn.
    const edges = M.listEdges(state.rig).filter((e) => M.findMember(state.rig, e.from) && M.findMember(state.rig, e.to));
    const pairCount = new Map();
    const pairIndex = new Map();
    const pairOf = (e) => [e.from, e.to].sort().join("|");
    for (const e of edges) pairCount.set(pairOf(e), (pairCount.get(pairOf(e)) || 0) + 1);

    for (const e of edges) {
      const pair = pairOf(e);
      const index = pairIndex.get(pair) || 0;
      pairIndex.set(pair, index + 1);
      const offset = (index - (pairCount.get(pair) - 1) / 2) * 26;
      const style = KINDS[e.kind] || { color: "#8a93a6", dash: "" };
      const geo = edgeGeometry(memberRectFor(e.from), memberRectFor(e.to), offset);
      const selected = isSelected("edge", e.key);

      const group = svg("g", { class: "link-group" + (selected ? " selected" : "") });
      const hit = svg("path", { d: geo.d, class: "link-hit" });
      hit.addEventListener("click", (event) => {
        event.stopPropagation();
        state.linkFrom = null;
        select("edge", e.key);
      });
      const line = svg("path", {
        d: geo.d,
        class: "link",
        stroke: style.color,
        "marker-end": `url(#arrow-${e.kind})`,
      });
      if (style.dash) line.setAttribute("stroke-dasharray", style.dash);
      const title = svg("title");
      title.textContent = `${e.from} ${e.kind} ${e.to}`;
      group.append(hit, line, title);
      if (selected) {
        const label = svg("text", { x: geo.mid.x, y: geo.mid.y - 6, "text-anchor": "middle", class: "link-label", fill: style.color });
        label.textContent = e.kind;
        group.append(label);
      }
      el.linkLayer.append(group);
    }
  }

  function renderPending() {
    if (state.linkFrom === null || !state.lastPoint || !state.rig) {
      el.pending.setAttribute("d", "");
      return;
    }
    const r = memberRectFor(state.linkFrom);
    const p1 = { x: r.x + r.w, y: r.y + r.h / 2 };
    const p2 = state.lastPoint;
    const dx = Math.max(40, Math.abs(p2.x - p1.x) / 2);
    el.pending.setAttribute("d", `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`);
    el.pending.setAttribute("stroke", KINDS[state.linkKind].color);
  }

  function renderLegend() {
    el.legend.replaceChildren();
    for (const [kind, style] of Object.entries(KINDS)) {
      const sample = svg("svg", { width: "28", height: "10" });
      const line = svg("line", { x1: "0", y1: "5", x2: "28", y2: "5", stroke: style.color, "stroke-width": "2" });
      if (style.dash) line.setAttribute("stroke-dasharray", style.dash);
      sample.append(line);
      el.legend.append(h("span", { title: style.meaning }, sample, kind));
    }
  }

  // ---------- rendering: inspector ----------

  let fieldCounter = 0;

  // A labelled input that saves on change. The save runs after the browser
  // has moved focus, so redrawing the panel can put focus back where it went.
  function field({ label, key, value, onCommit, type = "text", options, placeholder, note }) {
    const id = `f${++fieldCounter}`;
    let input;
    if (type === "select") {
      input = h(
        "select",
        { id, "data-key": key },
        options.map((opt) => h("option", { value: opt.value, text: opt.label, selected: opt.value === value }))
      );
    } else if (type === "textarea") {
      input = h("textarea", { id, "data-key": key, placeholder });
      input.value = value || "";
    } else {
      input = h("input", { id, type: "text", "data-key": key, placeholder, spellcheck: "false" });
      input.value = value || "";
    }
    if (readOnly()) input.disabled = true;
    input.addEventListener("change", () => {
      const next = input.value;
      setTimeout(() => onCommit(next), 0);
    });
    return h("label", { class: "field", for: id }, h("span", { text: label }), input, note ? h("div", { class: "note", text: note }) : null);
  }

  // A button that changes the rig; left out for view-only folder rigs.
  function editButton(attrs) {
    return readOnly() ? null : h("button", { type: "button", ...attrs });
  }

  function readonly(label, value) {
    return h("div", { class: "readonly" }, h("div", { class: "note", text: label }), h("code", { text: value }));
  }

  function focusField(key) {
    setTimeout(() => {
      const target = el.panel.querySelector(`[data-key="${key}"]`);
      if (target) {
        target.focus();
        if (target.select) target.select();
      }
    }, 0);
  }

  function edgeListItem(e) {
    return h(
      "li",
      { onclick: () => select("edge", e.key), title: KINDS[e.kind] ? KINDS[e.kind].meaning : e.kind },
      h("span", { class: "kind-dot", style: `background:${(KINDS[e.kind] || {}).color || "#8a93a6"}` }),
      `${e.from} ${e.kind} ${e.to}`
    );
  }

  function rigPanel(problems) {
    const rig = state.rig;
    const edges = M.listEdges(rig);
    const members = rig.pods.reduce((n, p) => n + p.members.length, 0);
    return [
      h("h3", { text: "Rig" }),
      field({ label: "Name", key: "rig-name", value: rig.name, onCommit: renameRig, note: "Seats are addressed as pod-member@name." }),
      field({
        label: "Summary",
        key: "rig-summary",
        type: "textarea",
        value: rig.summary,
        placeholder: "What this team is for",
        onCommit: (v) => apply(M.updateRigInfo(state.rig, { summary: v })),
      }),
      field({
        label: "Culture file",
        key: "rig-culture",
        value: rig.culture_file,
        placeholder: "e.g. CULTURE.md (optional)",
        onCommit: (v) => apply(M.updateRigInfo(state.rig, { culture_file: v })),
      }),
      h("p", { class: "note", text: `${rig.pods.length} pods, ${members} members, ${edges.length} links. ${problems.length ? "" : "OpenRig would accept this spec's structure."}` }),
      h("h2", { text: "Pods" }),
      h(
        "ul",
        { class: "list" },
        rig.pods.map((p) => h("li", { onclick: () => select("pod", p.id) }, `${p.label} (${p.id}), ${p.members.length} member${p.members.length === 1 ? "" : "s"}`))
      ),
      h("div", { class: "actions" }, editButton({ onclick: addPod, text: "Add pod" })),
    ];
  }

  function podPanel(podId) {
    const pod = M.findPod(state.rig, podId);
    return [
      h("h3", { text: `Pod ${pod.label}` }),
      field({ label: "Id", key: "pod-id", value: pod.id, onCommit: (v) => updatePod(podId, { id: v }), note: "No dots or @. Cross-pod links are renamed with it." }),
      field({ label: "Label", key: "pod-label", value: pod.label, onCommit: (v) => updatePod(podId, { label: v }) }),
      field({ label: "Summary", key: "pod-summary", type: "textarea", value: pod.summary, placeholder: "Optional", onCommit: (v) => updatePod(podId, { summary: v }) }),
      h("h2", { text: "Members" }),
      h(
        "ul",
        { class: "list" },
        pod.members.length
          ? pod.members.map((m) => h("li", { onclick: () => select("member", M.qualify(pod.id, m.id)) }, `${m.label || m.id} · ${m.runtime}`))
          : h("li", { class: "empty", text: "No members yet. A pod needs at least one." })
      ),
      h(
        "div",
        { class: "actions" },
        editButton({ onclick: () => addMember(podId), text: "Add member" }),
        editButton({ class: "danger", onclick: () => deletePod(podId), text: "Delete pod" })
      ),
    ];
  }

  function memberPanel(qualified) {
    const member = M.findMember(state.rig, qualified);
    const { podId } = M.splitQualified(qualified);
    const isTerminal = member.runtime === "terminal";
    const edges = M.listEdges(state.rig).filter((e) => e.from === qualified || e.to === qualified);
    const set = (patch) => updateMember(qualified, patch);
    return [
      h("h3", { text: member.label || member.id }),
      readonly("Session address", `${podId}-${member.id}@${state.rig.name}`),
      field({ label: "Id", key: "member-id", value: member.id, onCommit: (v) => set({ id: v }), note: "No dots or @. Links are renamed with it." }),
      field({ label: "Label", key: "member-label", value: member.label, placeholder: "Optional display name", onCommit: (v) => set({ label: v }) }),
      field({
        label: "Runtime",
        key: "member-runtime",
        type: "select",
        value: member.runtime,
        options: M.RUNTIMES.map((r) => ({ value: r, label: r })),
        onCommit: (v) => set({ runtime: v }),
      }),
      isTerminal
        ? h("p", { class: "note", text: "Terminal members always use agent_ref builtin:terminal and profile none." })
        : [
            field({
              label: "Agent ref",
              key: "member-agent-ref",
              value: member.agent_ref,
              onCommit: (v) => set({ agent_ref: v }),
              note: "local:relative/path or path:/absolute/path to a folder with agent.yaml",
            }),
            field({ label: "Profile", key: "member-profile", value: member.profile, onCommit: (v) => set({ profile: v }) }),
            field({ label: "Model", key: "member-model", value: member.model, placeholder: "Runtime default", onCommit: (v) => set({ model: v }) }),
          ],
      field({ label: "Working directory", key: "member-cwd", value: member.cwd, onCommit: (v) => set({ cwd: v }), note: "Relative paths start from the spec's folder." }),
      field({
        label: "Restore policy",
        key: "member-restore",
        type: "select",
        value: member.restore_policy || "",
        options: [{ value: "", label: "Agent default" }, ...M.RESTORE_POLICIES.map((p) => ({ value: p, label: p }))],
        onCommit: (v) => set({ restore_policy: v }),
      }),
      h("h2", { text: "Links" }),
      h("ul", { class: "list" }, edges.length ? edges.map(edgeListItem) : h("li", { class: "empty", text: "No links. Use the port on the canvas." })),
      h("div", { class: "actions" }, editButton({ class: "danger", onclick: () => deleteMember(qualified), text: "Delete member" })),
    ];
  }

  function edgePanel(key) {
    const edge = M.listEdges(state.rig).find((e) => e.key === key);
    return [
      h("h3", { text: "Link" }),
      readonly("From", memberName(edge.from)),
      readonly("To", memberName(edge.to)),
      field({
        label: "Kind",
        key: "edge-kind",
        type: "select",
        value: edge.kind,
        options: M.EDGE_KINDS.map((k) => ({ value: k, label: k })),
        onCommit: (kind) => {
          const result = M.updateEdgeKind(state.rig, key, kind);
          if (result.error) return apply(result);
          state.selected = { kind: "edge", id: M.listEdges(result.rig).find((e) => e.kind === kind && e.from === edge.from && e.to === edge.to).key };
          commit(result.rig);
        },
        note: KINDS[edge.kind] ? `${edge.from} ${KINDS[edge.kind].meaning} ${edge.to}.` : null,
      }),
      h("p", { class: "note", text: edge.podId ? `Stored in pod ${edge.podId}'s edges.` : "Stored in the rig's cross-pod edges." }),
      h(
        "div",
        { class: "actions" },
        editButton({
          class: "danger",
          text: "Delete link",
          onclick: () => {
            state.selected = null;
            commit(M.removeEdge(state.rig, key));
          },
        })
      ),
    ];
  }

  function yamlPanel() {
    const text = Y.toYaml(state.rig);
    return [
      h(
        "div",
        { class: "actions" },
        h("button", { type: "button", text: "Copy", onclick: () => copyText(text) }),
        h("button", { type: "button", text: "Download", onclick: () => downloadText(`${state.rig.name}.yaml`, text) })
      ),
      h("p", {
        class: "note",
        text: readOnly()
          ? "The spec as the editor reads it. Comments and formatting in the file are not shown."
          : "Launch with rig up <file>. Pod positions are editor-only and not in the spec.",
      }),
      h("pre", { class: "yaml", text }),
    ];
  }

  function copyText(text) {
    const fallback = () => {
      const area = h("textarea", { style: "position:fixed;opacity:0" });
      area.value = text;
      document.body.append(area);
      area.select();
      let copied = false;
      try {
        copied = document.execCommand("copy");
      } catch (err) {
        copied = false;
      }
      area.remove();
      showToast(copied ? "YAML copied" : "Could not copy; select the text and copy it yourself");
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(() => showToast("YAML copied"), fallback);
    } else {
      fallback();
    }
  }

  function downloadText(filename, text) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/yaml" }));
    const link = h("a", { href: url, download: filename });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderInspector(problems) {
    // Keep focus on the same field across a redraw.
    const active = document.activeElement;
    const activeKey = active && el.panel.contains(active) ? active.dataset.key : null;

    el.tabDetails.classList.toggle("active", state.tab === "details");
    el.tabYaml.classList.toggle("active", state.tab === "yaml");
    el.tabDetails.setAttribute("aria-selected", String(state.tab === "details"));
    el.tabYaml.setAttribute("aria-selected", String(state.tab === "yaml"));

    const hints = state.rig ? M.rigHints(state.rig) : [];
    el.problems.hidden = !(state.rig && (problems.length || hints.length));
    el.problems.className = "problems" + (problems.length ? "" : " hints");
    el.problems.replaceChildren();
    if (state.rig && problems.length) {
      el.problems.append(
        h("strong", { text: "OpenRig would refuse this spec:" }),
        h("ul", {}, problems.map((p) => h("li", { text: p })))
      );
    }
    if (state.rig && hints.length) {
      el.problems.append(
        h("strong", { text: "Accepted, but probably unfinished:" }),
        h("ul", {}, hints.map((p) => h("li", { text: p })))
      );
    }

    el.panel.replaceChildren();
    if (!state.rig) {
      el.panel.append(h("p", { class: "note", text: "Open a rig from the list, or create a new one." }));
      return;
    }
    if (state.folderView) {
      el.panel.append(
        h(
          "div",
          { class: "folder-banner" },
          h("strong", { text: "View only" }),
          h("div", { class: "note", text: `${state.folderView.label}: ${state.folderView.path}` }),
          state.folderView.shapeError
            ? h("div", { class: "note", text: `This file cannot be drawn: ${state.folderView.shapeError}.` })
            : h("button", { type: "button", text: "Make an editable copy", onclick: copyFolderRig })
        )
      );
      if (state.folderView.shapeError) return;
    }
    const sel = state.selected;
    let content;
    if (state.tab === "yaml") content = yamlPanel();
    else if (!sel) content = rigPanel(problems);
    else if (sel.kind === "pod") content = podPanel(sel.id);
    else if (sel.kind === "member") content = memberPanel(sel.id);
    else content = edgePanel(sel.id);
    if (sel && state.tab === "details") {
      content = [h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", text: "← Rig settings", onclick: () => clearSelection() })), ...content];
    }
    el.panel.append(...content.flat());

    if (activeKey) {
      const target = el.panel.querySelector(`[data-key="${activeKey}"]`);
      if (target) target.focus();
    }
  }

  // Drops a selection whose target no longer exists.
  function checkSelection() {
    // A link being drawn ends when its member goes away (deleted, renamed,
    // or changed in another tab).
    if (state.linkFrom !== null && (!state.rig || !M.findMember(state.rig, state.linkFrom))) {
      state.linkFrom = null;
    }
    const sel = state.selected;
    if (!sel || !state.rig) return;
    const exists =
      (sel.kind === "pod" && M.findPod(state.rig, sel.id)) ||
      (sel.kind === "member" && M.findMember(state.rig, sel.id)) ||
      (sel.kind === "edge" && M.listEdges(state.rig).some((e) => e.key === sel.id));
    if (!exists) state.selected = null;
  }

  function render() {
    checkSelection();
    // A folder file that cannot be drawn is not validated either.
    const drawable = state.rig && !(state.folderView && state.folderView.shapeError);
    let problems = [];
    try {
      problems = drawable ? M.validateRig(state.rig) : [];
    } catch (err) {
      // Safety net for folder files: show why instead of freezing the page.
      if (!state.folderView) throw err;
      state.folderView.shapeError = `the editor could not read it (${err.message})`;
      state.layout = {};
    }
    renderSidebar();
    renderToolbar(problems);
    if (state.drag) {
      renderLinks();
    } else {
      renderCanvas();
    }
    renderInspector(problems);
  }

  // ---------- pod dragging ----------

  function onPodPointerDown(event, podId, podEl) {
    if (event.button !== 0) return;
    state.justDragged = false;
    const start = stagePoint(event);
    const pos = state.layout[podId];
    state.drag = { podId, podEl, pointerId: event.pointerId, startX: start.x, startY: start.y, originX: pos.x, originY: pos.y, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPodPointerMove(event) {
    const drag = state.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = stagePoint(event);
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    const x = Math.max(0, Math.round(drag.originX + dx));
    const y = Math.max(0, Math.round(drag.originY + dy));
    state.layout = { ...state.layout, [drag.podId]: { x, y } };
    drag.podEl.style.left = `${x}px`;
    drag.podEl.style.top = `${y}px`;
    renderLinks();
  }

  function onPodPointerUp(event) {
    const drag = state.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    state.drag = null;
    if (drag.moved) {
      state.justDragged = true;
      if (!readOnly()) store.save(state.recordId, { layout: state.layout });
      render();
    }
  }

  // ---------- global events ----------

  el.canvas.addEventListener("pointermove", (event) => {
    if (state.linkFrom === null) return;
    state.lastPoint = stagePoint(event);
    renderPending();
  });

  el.canvas.addEventListener("click", (event) => {
    if (event.target.closest(".pod, .link-group")) return;
    if (state.linkFrom !== null) cancelLinking();
    else if (state.selected) clearSelection();
  });

  document.addEventListener("keydown", (event) => {
    if (event.target instanceof Element && event.target.closest("input, textarea, select")) return;
    if (event.key === "Escape") {
      if (state.linkFrom !== null) cancelLinking();
      else if (state.selected) clearSelection();
    } else if ((event.key === "Delete" || event.key === "Backspace") && state.selected) {
      event.preventDefault();
      deleteSelected();
    }
  });

  // Another tab changed the saved rigs: reload the list and the open rig.
  window.addEventListener("storage", (event) => {
    if (event.key !== window.RigStorage.STORAGE_KEY || state.drag) return;
    store.refresh();
    if (!state.recordId) return render();
    const record = store.get(state.recordId);
    if (!record) {
      showToast("This rig was deleted in another tab");
      const first = store.list()[0];
      openRig(first ? first.id : null);
      return;
    }
    state.rig = record.spec;
    state.layout = L.completeLayout(record.spec, record.layout, canvasWidth());
    render();
  });

  el.newRig.addEventListener("click", newRig);
  el.duplicateRig.addEventListener("click", duplicateRig);
  el.deleteRig.addEventListener("click", deleteRig);
  el.restoreExamples.addEventListener("click", restoreExamples);
  el.addPod.addEventListener("click", addPod);
  el.tabDetails.addEventListener("click", () => {
    state.tab = "details";
    render();
  });
  el.tabYaml.addEventListener("click", () => {
    state.tab = "yaml";
    render();
  });

  for (const kind of M.EDGE_KINDS) {
    el.linkKind.append(h("option", { value: kind, text: kind, title: KINDS[kind].meaning }));
  }
  el.linkKind.addEventListener("change", () => {
    state.linkKind = el.linkKind.value;
    renderPending();
  });

  // ---------- start ----------

  renderMarkers();
  renderLegend();
  const records = store.list();
  const last = recall();
  const firstStored = records.length ? records[0].id : null;
  openRig(records.some((r) => r.id === last) ? last : firstStored);
  // Folder rigs arrive after the page is drawn; reopen the last one if it
  // was a folder rig that is still there.
  loadFolders().then(() => {
    const reopen =
      last &&
      state.folders
        .flatMap((f) => f.rigs.map((r) => ({ folderId: f.id, path: r.path })))
        .find((r) => folderKey(r.folderId, r.path) === last);
    try {
      if (reopen) openFolderRig(reopen.folderId, reopen.path);
      else render();
    } catch (err) {
      console.error(err);
      openRig(firstStored);
    }
  });
})();

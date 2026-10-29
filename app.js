// OpenRig Status. Shows the rigs the local daemon is running (with
// seat status) and the rig definitions in the mounted spec folders, as read
// from server/server.js. Read-only: nothing here changes a rig.
// Spec rules live in rig-model.js, YAML in rig-yaml.js, geometry in
// rig-layout.js and status labels in rig-status.js.
(function () {
  "use strict";

  const M = window.RigModel;
  const Y = window.RigYaml;
  const L = window.RigLayout;
  const S = window.RigStatus;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const LAST_VIEW_KEY = "openrig-install-viewer.v1.last";
  const PANEL_WIDTH_KEY = "openrig-install-viewer.v1.inspector-width";
  const PANEL_COLLAPSED_KEY = "openrig-install-viewer.v1.inspector-collapsed";
  // New keys; the "install-viewer" prefix only matches the keys above.
  const SECTION_COLLAPSED_KEYS = {
    running: "openrig-install-viewer.v1.running-collapsed",
    definitions: "openrig-install-viewer.v1.definitions-collapsed",
  };
  // The details panel never gets narrower than it starts, and never so wide
  // that the rig list and a usable strip of canvas disappear.
  const PANEL_MIN = 340;
  const SIDEBAR_WIDTH = 240;
  const CANVAS_MIN = 360;
  const PANEL_KEY_STEP = 20;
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
  const sidebarSection = (name) => ({
    section: $(`${name}-section`),
    toggle: $(`toggle-${name}`),
    body: $(`${name}-body`),
    refresh: $(`refresh-${name}`),
  });
  const el = {
    sections: { running: sidebarSection("running"), definitions: sidebarSection("definitions") },
    readAt: $("read-at"),
    sidebarStatus: $("sidebar-status"),
    runningList: $("running-list"),
    definitionList: $("definition-list"),
    rigTitle: $("rig-title"),
    statusBadge: $("status-badge"),
    legend: $("legend"),
    canvas: $("canvas"),
    stage: $("stage"),
    markers: $("markers"),
    linkLayer: $("link-layer"),
    pods: $("pods"),
    empty: $("empty"),
    toast: $("toast"),
    tabDetails: $("tab-details"),
    tabYaml: $("tab-yaml"),
    problems: $("problems"),
    panel: $("panel"),
    layout: document.querySelector(".layout"),
    inspectorBody: $("inspector-body"),
    resizeHandle: $("inspector-resize"),
    collapse: $("collapse-inspector"),
    expand: $("expand-inspector"),
  };

  const state = {
    install: null, // from /api/install: { daemon, readAt, rigs }
    folders: [], // from /api/rigs
    foldersRead: false,
    offline: null, // why the page cannot read anything at all
    // Per sidebar section: "running" reads /api/install, "definitions" /api/rigs.
    errors: { running: null, definitions: null },
    loading: { running: false, definitions: false },
    // What is open: { kind: "running", rigId } or { kind: "definition", folderId, path }.
    view: null,
    rig: null, // the spec being drawn
    nodes: new Map(), // logicalId -> seat, for running rigs
    cannotDraw: null, // why the spec cannot be drawn
    layout: {},
    selected: null, // { kind: "pod" | "member" | "edge", id }
    tab: "details",
    drag: null,
    justDragged: false,
  };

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

  function storage() {
    try {
      return window.localStorage;
    } catch (err) {
      return null;
    }
  }

  // Remembering the open rig and the panel size is a convenience only.
  function saveSetting(key, value) {
    try {
      const s = storage();
      if (s) s.setItem(key, value);
    } catch (err) {
      // ignore
    }
  }

  function loadSetting(key) {
    try {
      const s = storage();
      return s ? s.getItem(key) : null;
    } catch (err) {
      return null;
    }
  }

  const remember = (key) => saveSetting(LAST_VIEW_KEY, key);
  const recall = () => loadSetting(LAST_VIEW_KEY);

  const text = (value) => (typeof value === "string" ? value : value === undefined || value === null ? "" : String(value));
  const viewKey = (view) => (view.kind === "running" ? `running:${view.rigId}` : `definition:${view.folderId}:${view.path}`);
  const isRunning = () => state.view !== null && state.view.kind === "running";

  function formatTime(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? text(iso) : date.toLocaleTimeString();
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

  function seatFor(qualified) {
    return state.nodes.get(qualified);
  }

  // ---------- loading ----------

  // A request that takes this long is given up on, so a refresh never sticks.
  const LOAD_TIMEOUT_MS = 20000;

  // Each sidebar section reads its own endpoint, so each can refresh alone.
  const SECTIONS = {
    running: {
      label: "Running rigs",
      url: "api/install",
      store: (data) => {
        state.install = data;
      },
    },
    definitions: {
      label: "Definitions",
      url: "api/rigs",
      store: (data) => {
        state.folders = Array.isArray(data.folders) ? data.folders : [];
        state.foldersRead = true;
      },
    },
  };

  const loadProblem = () => state.offline || state.errors.running || state.errors.definitions;

  function getJson(url) {
    const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LOAD_TIMEOUT_MS) : undefined;
    return window.fetch(url, { cache: "no-store", signal }).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    });
  }

  // Reads the named sections (both by default), then reopens the open rig
  // once, so the first load still opens the first running rig.
  function load(names = Object.keys(SECTIONS)) {
    if (!/^https?:$/.test(window.location.protocol) || typeof window.fetch !== "function") {
      state.offline = "Open this page through its server (docker compose up, see README) to see the install.";
      render();
      return Promise.resolve();
    }
    for (const name of names) state.loading[name] = true;
    renderSidebar();
    return Promise.all(names.map(readSection)).finally(() => {
      for (const name of names) state.loading[name] = false;
      reopen();
    });
  }

  function readSection(name) {
    return getJson(SECTIONS[name].url)
      .then((data) => {
        SECTIONS[name].store(data);
        state.errors[name] = null;
      })
      .catch((err) => {
        state.errors[name] = `Could not reach the viewer's server (${err.message}).`;
      });
  }

  // Says politely, for screen readers, how a refresh the person asked for
  // ended. The time keeps a repeat refresh from being an unchanged message.
  function announceRefresh(name) {
    const { label } = SECTIONS[name];
    const problem = state.offline || state.errors[name];
    el.sidebarStatus.textContent = problem
      ? `${label} could not be refreshed. ${problem}`
      : `${label} refreshed at ${new Date().toLocaleTimeString()}.`;
  }

  function findRunning(rigId) {
    return state.install && state.install.rigs.find((r) => r.rigId === rigId);
  }

  function findDefinition(folderId, path) {
    const folder = state.folders.find((f) => f.id === folderId);
    const entry = folder && folder.rigs.find((r) => r.path === path);
    return entry ? { folder, entry } : null;
  }

  function allViews() {
    const running = ((state.install && state.install.rigs) || []).map((r) => ({ kind: "running", rigId: r.rigId }));
    const definitions = state.folders.flatMap((f) => f.rigs.map((r) => ({ kind: "definition", folderId: f.id, path: r.path })));
    return [...running, ...definitions];
  }

  // After loading: keep the open rig if it still exists, else the last one
  // opened, else the first running rig.
  function reopen() {
    const views = allViews();
    const wanted = [state.view && viewKey(state.view), recall()].filter(Boolean);
    const next = wanted.map((key) => views.find((v) => viewKey(v) === key)).find(Boolean) || views[0] || null;
    const sameView = Boolean(next && state.view && viewKey(next) === viewKey(state.view));
    try {
      open(next, { keepLayout: sameView });
    } catch (err) {
      console.error(err);
      state.view = null;
      state.rig = null;
      render();
    }
  }

  function open(view, { keepLayout = false } = {}) {
    if (!keepLayout) {
      state.selected = null;
      state.layout = {};
    }
    state.view = view;
    state.rig = null;
    state.nodes = new Map();
    state.cannotDraw = null;
    if (view && view.kind === "running") {
      const rig = findRunning(view.rigId);
      state.rig = rig.spec;
      state.nodes = new Map(rig.nodes.filter((n) => typeof n.logicalId === "string").map((n) => [n.logicalId, n]));
      state.cannotDraw = rig.specError || (rig.spec ? M.shapeProblem(rig.spec) : "OpenRig did not return a spec");
    } else if (view) {
      const { entry } = findDefinition(view.folderId, view.path);
      state.rig = entry.spec;
      state.cannotDraw = M.shapeProblem(entry.spec);
    }
    if (state.rig && !state.cannotDraw) state.layout = L.completeLayout(state.rig, state.layout, canvasWidth());
    if (view) remember(viewKey(view));
    render();
    if (!keepLayout && typeof el.canvas.scrollTo === "function") el.canvas.scrollTo(0, 0);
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

  // ---------- rendering: sidebar ----------

  function rigButton({ active, title, label, meta, tone, onclick }) {
    return h(
      "li",
      {},
      h(
        "button",
        { type: "button", class: active ? "active" : "", "aria-current": active ? "true" : null, title, onclick },
        tone ? h("span", { class: `dot tone-${tone}`, "aria-hidden": "true" }) : null,
        label,
        h("span", { class: "rig-meta", text: meta })
      )
    );
  }

  // While a section loads its icon spins and ignores clicks. It uses
  // aria-disabled, not disabled, so a keyboard user keeps focus on it; the
  // list it fills is marked busy.
  function renderSectionBusy(name, list) {
    const busy = state.loading[name];
    const button = el.sections[name].refresh;
    button.classList.toggle("busy", busy);
    if (busy) {
      button.setAttribute("aria-disabled", "true");
      list.setAttribute("aria-busy", "true");
    } else {
      button.removeAttribute("aria-disabled");
      list.removeAttribute("aria-busy");
    }
  }

  function renderSidebar() {
    renderSectionBusy("running", el.runningList);
    renderSectionBusy("definitions", el.definitionList);
    renderRunning();
    renderDefinitions();
  }

  function renderRunning() {
    el.runningList.replaceChildren();
    const error = state.offline || state.errors.running;
    if (error) {
      el.runningList.append(h("p", { class: "status-note warning", text: error }));
      el.readAt.textContent = "";
      return;
    }
    const install = state.install;
    if (!install) {
      el.readAt.textContent = "Loading…";
      return;
    }
    el.readAt.textContent = `As of ${formatTime(install.readAt)}`;
    if (!install.daemon.ok) {
      el.runningList.append(h("p", { class: "status-note warning", text: install.daemon.error }));
    } else if (install.rigs.length === 0) {
      el.runningList.append(h("p", { class: "note", text: "OpenRig has no rigs." }));
    }
    const list = h("ul", { class: "rig-list" });
    for (const rig of install.rigs) {
      const status = S.rigStatus(rig);
      const active = isRunning() && state.view.rigId === rig.rigId;
      list.append(
        rigButton({
          active,
          title: `${text(rig.name)}: ${status.label}`,
          label: text(rig.name),
          meta: `${status.label} · ${status.summary}`,
          tone: status.tone,
          onclick: () => open({ kind: "running", rigId: rig.rigId }),
        })
      );
    }
    el.runningList.append(list);
  }

  function renderDefinitions() {
    el.definitionList.replaceChildren();
    if (state.offline) return;
    if (state.errors.definitions) {
      el.definitionList.append(h("p", { class: "status-note warning", text: state.errors.definitions }));
      return;
    }
    if (!state.foldersRead) {
      el.definitionList.append(h("p", { class: "note", text: "Loading…" }));
      return;
    }
    for (const folder of state.folders) {
      const section = h("section", { class: "folder" }, h("h3", { text: folder.label }));
      if (folder.error) section.append(h("p", { class: "status-note warning", text: folder.error }));
      else if (folder.rigs.length === 0 && folder.errors.length === 0) section.append(h("p", { class: "note", text: "No rig specs found." }));
      const items = h("ul", { class: "rig-list" });
      for (const entry of folder.rigs) {
        const active = state.view && state.view.kind === "definition" && state.view.folderId === folder.id && state.view.path === entry.path;
        const name = entry.spec && typeof entry.spec.name === "string" ? entry.spec.name : "(no name)";
        items.append(
          rigButton({
            active,
            title: entry.path,
            label: name,
            meta: entry.path,
            onclick: () => open({ kind: "definition", folderId: folder.id, path: entry.path }),
          })
        );
      }
      section.append(items);
      if (folder.errors.length) {
        section.append(h("ul", { class: "folder-errors" }, folder.errors.map((e) => h("li", { text: `${e.path}: ${e.error}` }))));
      }
      if (folder.truncated) section.append(h("p", { class: "note", text: "Stopped after the first 2000 YAML files." }));
      el.definitionList.append(section);
    }
  }

  // ---------- rendering: toolbar ----------

  function renderToolbar(problems) {
    el.statusBadge.className = "badge";
    el.statusBadge.textContent = "";
    if (!state.view) {
      el.rigTitle.textContent = loadProblem() ? "" : "No rig open";
      return;
    }
    const name = state.rig && typeof state.rig.name === "string" ? state.rig.name : "(no name)";
    if (isRunning()) {
      const rig = findRunning(state.view.rigId);
      const status = S.rigStatus(rig);
      el.rigTitle.textContent = `${text(rig.name)} · in OpenRig`;
      el.statusBadge.textContent = status.label;
      el.statusBadge.className = `badge tone-${status.tone}`;
      return;
    }
    const { folder } = findDefinition(state.view.folderId, state.view.path);
    el.rigTitle.textContent = `${name} · definition in ${folder.label}`;
    if (state.cannotDraw) {
      el.statusBadge.textContent = "Cannot draw";
      el.statusBadge.className = "badge tone-bad";
    } else if (problems.length === 0) {
      el.statusBadge.textContent = "Valid spec";
      el.statusBadge.className = "badge tone-ok";
    } else {
      el.statusBadge.textContent = `${problems.length} problem${problems.length === 1 ? "" : "s"}`;
      el.statusBadge.className = "badge tone-warn";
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

  function renderCanvas() {
    el.pods.replaceChildren();
    el.linkLayer.replaceChildren();
    if (!state.rig || state.cannotDraw) {
      el.empty.hidden = false;
      el.empty.textContent = state.cannotDraw
        ? `This rig cannot be drawn: ${state.cannotDraw}.`
        : loadProblem() || (state.install ? "Nothing to show. Pick a rig on the left." : "Loading…");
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
  }

  function createPodEl(pod, pos, size) {
    const node = h("div", { class: "pod" + (isSelected("pod", pod.id) ? " selected" : ""), "data-pod": pod.id });
    node.style.left = `${pos.x}px`;
    node.style.top = `${pos.y}px`;
    node.style.width = `${size.w}px`;
    node.style.height = `${size.h}px`;
    node.addEventListener("click", (event) => {
      if (event.target === node || event.target.classList.contains("pod-empty")) select("pod", pod.id);
    });

    const header = h("div", { class: "pod-header", title: "Drag to move. Click for details." }, h("strong", { text: text(pod.label) || pod.id }), h("span", { class: "pod-id", text: pod.id }));
    header.addEventListener("pointerdown", (event) => onPodPointerDown(event, pod.id, node));
    header.addEventListener("pointermove", onPodPointerMove);
    header.addEventListener("pointerup", onPodPointerUp);
    header.addEventListener("pointercancel", onPodPointerUp);
    header.addEventListener("click", () => {
      if (state.justDragged) {
        state.justDragged = false;
        return;
      }
      select("pod", pod.id);
    });
    node.append(header);

    if (pod.members.length === 0) node.append(h("div", { class: "pod-empty", text: "No members" }));
    pod.members.forEach((member, index) => {
      const qualified = M.qualify(pod.id, member.id);
      const rect = L.memberRect(pos, index);
      const status = isRunning() ? S.seatStatus(seatFor(qualified)) : null;
      const sub = status ? status.label : `${text(member.runtime)}${member.model ? " · " + text(member.model) : ""}`;
      const memberEl = h(
        "div",
        {
          class: "member" + (isSelected("member", qualified) ? " selected" : "") + (status ? ` tone-${status.tone}` : ""),
          title: `${qualified} · ${text(member.runtime)}${status ? " · " + status.label : ""}`,
          "data-member": qualified,
          onclick: (event) => {
            event.stopPropagation();
            select("member", qualified);
          },
        },
        h("div", { class: "member-name", text: text(member.label) || member.id }),
        h("div", { class: "member-sub" }, status ? h("span", { class: `dot tone-${status.tone}`, "aria-hidden": "true" }) : null, sub)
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
    const mid = { x: (p1.x + 3 * c1.x + 3 * c2.x + p2.x) / 8, y: (p1.y + 3 * c1.y + 3 * c2.y + p2.y) / 8 };
    return { d: `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p2.x} ${p2.y}`, mid };
  }

  function renderLinks() {
    el.linkLayer.replaceChildren();
    if (!state.rig || state.cannotDraw) return;
    // Links to members that do not exist are listed as problems, not drawn.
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
        select("edge", e.key);
      });
      const line = svg("path", { d: geo.d, class: "link", stroke: style.color });
      if (KINDS[e.kind]) line.setAttribute("marker-end", `url(#arrow-${e.kind})`);
      if (style.dash) line.setAttribute("stroke-dasharray", style.dash);
      const title = svg("title");
      title.textContent = `${e.from} ${text(e.kind)} ${e.to}`;
      group.append(hit, line, title);
      if (selected) {
        const label = svg("text", { x: geo.mid.x, y: geo.mid.y - 6, "text-anchor": "middle", class: "link-label", fill: style.color });
        label.textContent = text(e.kind);
        group.append(label);
      }
      el.linkLayer.append(group);
    }
  }

  // ---------- rendering: inspector ----------

  function row(label, value) {
    if (value === undefined || value === null || value === "") return null;
    return h("div", { class: "row" }, h("div", { class: "row-label", text: label }), h("div", { class: "row-value", text: text(value) }));
  }

  function codeRow(label, value) {
    if (!value) return null;
    return h("div", { class: "row" }, h("div", { class: "row-label", text: label }), h("code", { class: "row-value", text: text(value) }));
  }

  function statusRow(status) {
    return h(
      "div",
      { class: "row" },
      h("div", { class: "row-label", text: "Status" }),
      h("div", { class: "row-value" }, h("span", { class: `dot tone-${status.tone}`, "aria-hidden": "true" }), status.label)
    );
  }

  function edgeListItem(e) {
    return h(
      "li",
      { onclick: () => select("edge", e.key), title: KINDS[e.kind] ? KINDS[e.kind].meaning : text(e.kind) },
      h("span", { class: "kind-dot", style: `background:${(KINDS[e.kind] || {}).color || "#8a93a6"}` }),
      `${e.from} ${text(e.kind)} ${e.to}`
    );
  }

  function memberListItem(pod, m) {
    const qualified = M.qualify(pod.id, m.id);
    const status = isRunning() ? S.seatStatus(seatFor(qualified)) : null;
    return h(
      "li",
      { onclick: () => select("member", qualified) },
      status ? h("span", { class: `dot tone-${status.tone}`, "aria-hidden": "true" }) : null,
      `${text(m.label) || m.id}${status ? ` · ${status.label}` : ` · ${text(m.runtime)}`}`
    );
  }

  function rigPanel() {
    const rig = state.rig;
    const pods = Array.isArray(rig && rig.pods) ? rig.pods : [];
    const members = pods.reduce((n, p) => n + (Array.isArray(p.members) ? p.members.length : 0), 0);
    const content = [];
    if (isRunning()) {
      const entry = findRunning(state.view.rigId);
      const status = S.rigStatus(entry);
      content.push(
        h("h3", { text: text(entry.name) }),
        statusRow(status),
        row("Seats", status.summary),
        row("Up for", entry.uptime),
        row("Last snapshot", entry.latestSnapshot),
        row("Status as of", formatTime(state.install.readAt)),
        codeRow("Rig id", entry.rigId)
      );
      if (entry.nodesError) content.push(h("p", { class: "status-note warning", text: entry.nodesError }));
      const specIds = new Set(pods.flatMap((p) => (Array.isArray(p.members) ? p.members.map((m) => M.qualify(p.id, m.id)) : [])));
      const extra = [...state.nodes.keys()].filter((id) => !specIds.has(id));
      if (extra.length) content.push(h("p", { class: "note", text: `Seats not in the spec: ${extra.join(", ")}` }));
    } else if (state.view) {
      const { folder } = findDefinition(state.view.folderId, state.view.path);
      content.push(h("h3", { text: rig && typeof rig.name === "string" ? rig.name : "(no name)" }), row("Folder", folder.label), codeRow("File", state.view.path));
    }
    if (rig && !state.cannotDraw) {
      content.push(
        row("Summary", rig.summary),
        row("Culture file", rig.culture_file),
        row("Contents", `${pods.length} pods, ${members} members, ${M.listEdges(rig).length} links`),
        h("h2", { text: "Pods" }),
        h(
          "ul",
          { class: "list" },
          pods.map((p) => h("li", { onclick: () => select("pod", p.id) }, `${text(p.label) || p.id} (${p.id}), ${p.members.length} member${p.members.length === 1 ? "" : "s"}`))
        )
      );
    }
    return content;
  }

  function podPanel(podId) {
    const pod = M.findPod(state.rig, podId);
    return [
      h("h3", { text: `Pod ${text(pod.label) || pod.id}` }),
      codeRow("Id", pod.id),
      row("Summary", pod.summary),
      h("h2", { text: "Members" }),
      h("ul", { class: "list" }, pod.members.length ? pod.members.map((m) => memberListItem(pod, m)) : h("li", { class: "empty", text: "No members." })),
    ];
  }

  function memberPanel(qualified) {
    const member = M.findMember(state.rig, qualified);
    const { podId } = M.splitQualified(qualified);
    const edges = M.listEdges(state.rig).filter((e) => e.from === qualified || e.to === qualified);
    const content = [h("h3", { text: text(member.label) || member.id })];
    if (isRunning()) {
      const seat = seatFor(qualified);
      const status = S.seatStatus(seat);
      content.push(statusRow(status));
      if (status.detail) content.push(h("p", { class: `status-note ${status.tone === "bad" ? "warning" : ""}`, text: status.detail }));
      if (seat) {
        const work = [
          seat.inProgressWorkCount ? `${seat.inProgressWorkCount} in progress` : null,
          seat.pendingWorkCount ? `${seat.pendingWorkCount} pending` : null,
          seat.blockedWorkCount ? `${seat.blockedWorkCount} blocked` : null,
        ].filter(Boolean);
        content.push(
          codeRow("Session", seat.canonicalSessionName),
          row("Session state", seat.sessionStatus),
          row("Startup", seat.startupStatus),
          row("Activity", seat.activity),
          row("Queue work", work.length ? work.join(", ") : "none"),
          row("Last activity", seat.lastActivityAt ? formatTime(seat.lastActivityAt) : null),
          codeRow("Attach", seat.tmuxAttachCommand)
        );
      }
    } else {
      content.push(codeRow("Session address", `${podId}-${member.id}@${text(state.rig.name)}`));
    }
    content.push(
      row("Runtime", member.runtime),
      row("Model", member.model),
      codeRow("Agent ref", member.agent_ref),
      row("Profile", member.profile),
      codeRow("Working directory", member.cwd),
      row("Restore policy", member.restore_policy),
      h("h2", { text: "Links" }),
      h("ul", { class: "list" }, edges.length ? edges.map(edgeListItem) : h("li", { class: "empty", text: "No links." }))
    );
    return content;
  }

  function edgePanel(key) {
    const edge = M.listEdges(state.rig).find((e) => e.key === key);
    const style = KINDS[edge.kind];
    return [
      h("h3", { text: "Link" }),
      codeRow("From", edge.from),
      codeRow("To", edge.to),
      row("Kind", edge.kind),
      style ? h("p", { class: "note", text: `${edge.from} ${style.meaning} ${edge.to}.` }) : null,
      h("p", { class: "note", text: edge.podId ? `Stored in pod ${edge.podId}'s edges.` : "Stored in the rig's cross-pod edges." }),
    ];
  }

  function yamlPanel() {
    const yaml = Y.toYaml(state.rig);
    return [
      h(
        "div",
        { class: "actions" },
        h("button", { type: "button", text: "Copy", onclick: () => copyText(yaml) }),
        h("button", { type: "button", text: "Download", onclick: () => downloadText(`${text(state.rig.name) || "rig"}.yaml`, yaml) })
      ),
      h("p", {
        class: "note",
        text: isRunning() ? "The spec OpenRig would use to recreate this rig." : "The definition as read from its file. Comments and formatting are not shown.",
      }),
      h("pre", { class: "yaml", text: yaml }),
    ];
  }

  function copyText(value) {
    const fallback = () => {
      const area = h("textarea", { style: "position:fixed;opacity:0" });
      area.value = value;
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
      navigator.clipboard.writeText(value).then(() => showToast("YAML copied"), fallback);
    } else {
      fallback();
    }
  }

  function downloadText(filename, value) {
    const url = URL.createObjectURL(new Blob([value], { type: "text/yaml" }));
    const link = h("a", { href: url, download: filename });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Running rigs list seats that need a look; definitions list what
  // OpenRig would refuse.
  function renderProblems(problems) {
    el.problems.replaceChildren();
    el.problems.className = "problems";
    let title = null;
    let items = [];
    if (isRunning() && !state.cannotDraw && findRunning(state.view.rigId).status === "running") {
      // Every member of the spec, so one without a seat is listed too. In a
      // running rig a stopped seat needs a look as much as a flagged one; a
      // rig that is down is not a list of problems.
      items = state.rig.pods
        .flatMap((p) => p.members.map((m) => M.qualify(p.id, m.id)))
        .map((id) => ({ id, s: S.seatStatus(seatFor(id)) }))
        .filter(({ s }) => s.tone !== "ok" && s.tone !== "busy")
        .map(({ id, s }) => `${id}: ${s.label}${s.detail ? ` – ${s.detail}` : ""}`);
      title = "Needs a look:";
    } else if (state.view && !state.cannotDraw) {
      items = problems;
      title = "OpenRig would refuse this spec:";
      const hints = M.rigHints(state.rig);
      if (!items.length && hints.length) {
        items = hints;
        title = "Accepted, but probably unfinished:";
        el.problems.className = "problems hints";
      }
    }
    el.problems.hidden = items.length === 0;
    if (items.length) el.problems.append(h("strong", { text: title }), h("ul", {}, items.map((p) => h("li", { text: p }))));
  }

  function renderInspector(problems) {
    el.tabDetails.classList.toggle("active", state.tab === "details");
    el.tabYaml.classList.toggle("active", state.tab === "yaml");
    el.tabDetails.setAttribute("aria-selected", String(state.tab === "details"));
    el.tabYaml.setAttribute("aria-selected", String(state.tab === "yaml"));
    renderProblems(problems);

    el.panel.replaceChildren();
    if (!state.view) {
      el.panel.append(h("p", { class: "note", text: "Pick a rig on the left." }));
      return;
    }
    const sel = state.selected;
    let content;
    if (state.tab === "yaml" && state.rig && typeof state.rig === "object") content = yamlPanel();
    else if (!sel || state.cannotDraw) content = rigPanel();
    else if (sel.kind === "pod") content = podPanel(sel.id);
    else if (sel.kind === "member") content = memberPanel(sel.id);
    else content = edgePanel(sel.id);
    if (sel && state.tab === "details" && !state.cannotDraw) {
      content = [h("div", { class: "actions" }, h("button", { type: "button", class: "secondary", text: "← Rig", onclick: clearSelection })), ...content];
    }
    if (state.cannotDraw) content.push(h("p", { class: "status-note warning", text: `Cannot draw: ${state.cannotDraw}.` }));
    el.panel.append(...content.flat().filter(Boolean));
  }

  // Drops a selection whose target no longer exists (e.g. after a refresh).
  function checkSelection() {
    const sel = state.selected;
    if (!sel) return;
    if (!state.rig || state.cannotDraw) {
      state.selected = null;
      return;
    }
    const exists =
      (sel.kind === "pod" && M.findPod(state.rig, sel.id)) ||
      (sel.kind === "member" && M.findMember(state.rig, sel.id)) ||
      (sel.kind === "edge" && M.listEdges(state.rig).some((e) => e.key === sel.id));
    if (!exists) state.selected = null;
  }

  function render() {
    checkSelection();
    const problems = state.view && state.view.kind === "definition" && !state.cannotDraw ? M.validateRig(state.rig) : [];
    renderSidebar();
    renderToolbar(problems);
    if (state.drag) renderLinks();
    else renderCanvas();
    renderInspector(problems);
  }

  // ---------- pod dragging (positions are kept only while open) ----------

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
      render();
    }
  }

  // ---------- details panel: resize and collapse ----------

  const panel = { width: PANEL_MIN, collapsed: false, drag: null };

  function clampPanelWidth(width) {
    const max = Math.max(PANEL_MIN, (window.innerWidth || 0) - SIDEBAR_WIDTH - CANVAS_MIN);
    const value = Number.isFinite(width) ? Math.round(width) : PANEL_MIN;
    return Math.min(max, Math.max(PANEL_MIN, value));
  }

  function setPanelWidth(width, { save = true } = {}) {
    panel.width = clampPanelWidth(width);
    el.layout.style.setProperty("--inspector-width", `${panel.width}px`);
    el.resizeHandle.setAttribute("aria-valuemin", String(PANEL_MIN));
    el.resizeHandle.setAttribute("aria-valuemax", String(clampPanelWidth(Infinity)));
    el.resizeHandle.setAttribute("aria-valuenow", String(panel.width));
    if (save) saveSetting(PANEL_WIDTH_KEY, String(panel.width));
  }

  function setPanelCollapsed(collapsed, { save = true } = {}) {
    panel.collapsed = collapsed;
    el.layout.classList.toggle("inspector-collapsed", collapsed);
    el.inspectorBody.hidden = collapsed;
    el.expand.hidden = !collapsed;
    el.expand.setAttribute("aria-expanded", String(!collapsed));
    el.collapse.setAttribute("aria-expanded", String(!collapsed));
    if (save) saveSetting(PANEL_COLLAPSED_KEY, String(collapsed));
  }

  el.resizeHandle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    panel.drag = { pointerId: event.pointerId, startX: event.clientX, startWidth: panel.width };
    el.resizeHandle.setPointerCapture(event.pointerId);
    el.resizeHandle.classList.add("active");
    el.layout.classList.add("resizing");
  });
  el.resizeHandle.addEventListener("pointermove", (event) => {
    if (!panel.drag || panel.drag.pointerId !== event.pointerId) return;
    // The handle is on the panel's left edge: moving left widens it.
    setPanelWidth(panel.drag.startWidth + (panel.drag.startX - event.clientX), { save: false });
  });
  const endPanelDrag = (event) => {
    if (!panel.drag || panel.drag.pointerId !== event.pointerId) return;
    panel.drag = null;
    el.resizeHandle.classList.remove("active");
    el.layout.classList.remove("resizing");
    saveSetting(PANEL_WIDTH_KEY, String(panel.width));
  };
  el.resizeHandle.addEventListener("pointerup", endPanelDrag);
  el.resizeHandle.addEventListener("pointercancel", endPanelDrag);
  el.resizeHandle.addEventListener("keydown", (event) => {
    const next = {
      ArrowLeft: panel.width + PANEL_KEY_STEP,
      ArrowRight: panel.width - PANEL_KEY_STEP,
      Home: PANEL_MIN,
      End: Infinity,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setPanelWidth(next);
  });
  el.collapse.addEventListener("click", () => {
    setPanelCollapsed(true);
    el.expand.focus();
  });
  el.expand.addEventListener("click", () => {
    setPanelCollapsed(false);
    el.collapse.focus();
  });
  // A narrower window can no longer fit a wide panel; shrink it, but keep the
  // saved width for when the window is wide again.
  window.addEventListener("resize", () => setPanelWidth(Number(loadSetting(PANEL_WIDTH_KEY)) || panel.width, { save: false }));

  // ---------- sidebar sections: collapse and refresh ----------

  function setSectionCollapsed(name, collapsed, { save = true } = {}) {
    const { section, toggle, body } = el.sections[name];
    section.classList.toggle("collapsed", collapsed);
    body.hidden = collapsed;
    toggle.setAttribute("aria-expanded", String(!collapsed));
    if (save) saveSetting(SECTION_COLLAPSED_KEYS[name], String(collapsed));
  }

  // The toggle and the refresh icon are separate buttons, so refreshing
  // never collapses a section.
  for (const name of Object.keys(SECTIONS)) {
    const { toggle, body, refresh } = el.sections[name];
    toggle.addEventListener("click", () => setSectionCollapsed(name, !body.hidden));
    refresh.addEventListener("click", () => {
      if (state.loading[name]) return;
      load([name]).then(() => announceRefresh(name));
    });
  }

  // ---------- events ----------

  el.canvas.addEventListener("click", (event) => {
    if (event.target.closest(".pod, .link-group")) return;
    if (state.selected) clearSelection();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.selected) clearSelection();
  });

  el.tabDetails.addEventListener("click", () => {
    state.tab = "details";
    render();
  });
  el.tabYaml.addEventListener("click", () => {
    state.tab = "yaml";
    render();
  });

  // ---------- start ----------

  setPanelWidth(Number(loadSetting(PANEL_WIDTH_KEY)), { save: false });
  setPanelCollapsed(loadSetting(PANEL_COLLAPSED_KEY) === "true", { save: false });
  for (const [name, key] of Object.entries(SECTION_COLLAPSED_KEYS)) setSectionCollapsed(name, loadSetting(key) === "true", { save: false });
  renderMarkers();
  renderLegend();
  render();
  load();
})();

// UI for the agent linker. Graph rules live in graph.js (AgentGraph);
// this file only handles drawing and pointer/keyboard interaction.
(function () {
  "use strict";

  const G = window.AgentGraph;
  const NODE_W = 168;
  const NODE_H = 60;
  const DRAG_THRESHOLD = 3;
  const SVG_NS = "http://www.w3.org/2000/svg";

  const TYPE_COLORS = {
    Planner: "var(--type-planner)",
    Researcher: "var(--type-researcher)",
    Coder: "var(--type-coder)",
    Reviewer: "var(--type-reviewer)",
    Tester: "var(--type-tester)",
  };

  const el = {
    canvas: document.getElementById("canvas"),
    nodes: document.getElementById("nodes"),
    linkLayer: document.getElementById("link-layer"),
    pending: document.getElementById("pending-link"),
    palette: document.getElementById("palette-buttons"),
    clear: document.getElementById("clear-btn"),
    selection: document.getElementById("selection"),
    linkList: document.getElementById("link-list"),
    linkCount: document.getElementById("link-count"),
    toast: document.getElementById("toast"),
  };

  const state = {
    graph: G.createGraph(),
    selected: null, // { kind: "agent" | "link", id }
    linkFrom: null, // agent id while a link is being drawn
    drag: null,
    editing: null, // agent id whose name is being edited
  };

  const nodeEls = new Map();
  let toastTimer = null;

  // ---------- helpers ----------

  function canvasPoint(event) {
    const rect = el.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function outPort(agent) {
    return { x: agent.x + NODE_W, y: agent.y + NODE_H / 2 };
  }

  function inPort(agent) {
    return { x: agent.x, y: agent.y + NODE_H / 2 };
  }

  function curve(p1, p2) {
    const dx = Math.max(40, Math.abs(p2.x - p1.x) / 2);
    return `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y}, ${p2.x - dx} ${p2.y}, ${p2.x} ${p2.y}`;
  }

  function isSelected(kind, id) {
    return state.selected !== null && state.selected.kind === kind && state.selected.id === id;
  }

  function linkLabel(link) {
    const from = G.findAgent(state.graph, link.from);
    const to = G.findAgent(state.graph, link.to);
    return `${from.name} → ${to.name}`;
  }

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove("visible"), 2200);
  }

  function nextSlot() {
    return G.findFreeSlot(state.graph, {
      width: el.canvas.clientWidth || 800,
      height: el.canvas.clientHeight || 600,
      nodeW: NODE_W,
      nodeH: NODE_H,
    });
  }

  // ---------- actions ----------

  function addAgent(type, position) {
    const pos = position || nextSlot();
    const result = G.addAgent(state.graph, { type, x: pos.x, y: pos.y });
    state.graph = result.graph;
    state.selected = { kind: "agent", id: result.agent.id };
    render();
    return result.agent;
  }

  function startLinking(agentId) {
    state.linkFrom = agentId;
    state.selected = null;
    render();
    const agent = G.findAgent(state.graph, agentId);
    showToast(`Linking from ${agent.name}: click a target agent (Esc to cancel)`);
  }

  function cancelLinking() {
    if (state.linkFrom === null) return;
    state.linkFrom = null;
    showToast("Linking cancelled");
    render();
  }

  function completeLink(targetId) {
    const result = G.addLink(state.graph, state.linkFrom, targetId);
    state.linkFrom = null;
    if (result.error) {
      showToast(result.error);
    } else {
      state.graph = result.graph;
      state.selected = { kind: "link", id: result.link.id };
      showToast(`Linked ${linkLabel(result.link)}`);
    }
    render();
  }

  function deleteSelected() {
    if (!state.selected) return;
    const { kind, id } = state.selected;
    state.graph = kind === "agent" ? G.removeAgent(state.graph, id) : G.removeLink(state.graph, id);
    state.selected = null;
    render();
  }

  // Swaps the agent's name for a text box. Enter or clicking away saves,
  // Esc cancels. A refused name keeps the box open on Enter and reverts on blur.
  function startRename(agentId) {
    if (state.editing !== null) return;
    const agent = G.findAgent(state.graph, agentId);
    const nameEl = nodeEls.get(agentId).querySelector(".agent-name");
    state.linkFrom = null;
    state.selected = { kind: "agent", id: agentId };
    state.editing = agentId;
    render();

    const input = document.createElement("input");
    input.type = "text";
    input.className = "rename-input";
    input.value = agent.name;
    input.maxLength = G.MAX_NAME_LENGTH;
    input.setAttribute("aria-label", `Rename ${agent.name}`);
    nameEl.replaceChildren(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (commit, keepOpenOnError) => {
      if (finished) return;
      if (commit) {
        const result = G.renameAgent(state.graph, agentId, input.value);
        if (result.error) {
          showToast(result.error);
          if (keepOpenOnError) return;
        } else if (G.findAgent(result.graph, agentId).name !== agent.name) {
          state.graph = result.graph;
          showToast(`Renamed to ${G.findAgent(state.graph, agentId).name}`);
        }
      }
      finished = true;
      state.editing = null;
      render();
    };

    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") finish(true, true);
      else if (event.key === "Escape") finish(false);
    });
    input.addEventListener("blur", () => finish(true, false));
    // Clicks inside the box must not start a drag or select/link agents.
    for (const type of ["pointerdown", "pointerup", "click", "dblclick"]) {
      input.addEventListener(type, (event) => event.stopPropagation());
    }
  }

  function select(kind, id) {
    state.selected = { kind, id };
    render();
  }

  function clearSelection() {
    if (state.selected === null) return;
    state.selected = null;
    render();
  }

  // ---------- rendering ----------

  function createNodeEl(agent) {
    const node = document.createElement("div");
    node.className = "agent";
    node.dataset.id = agent.id;
    node.style.setProperty("--type-color", TYPE_COLORS[agent.type]);

    const name = document.createElement("div");
    name.className = "agent-name";
    name.textContent = agent.name;

    const type = document.createElement("div");
    type.className = "agent-type";
    type.textContent = agent.type;

    const port = document.createElement("button");
    port.type = "button";
    port.className = "port";
    port.setAttribute("aria-label", `Link from ${agent.name}`);
    port.title = "Click, then click another agent to link";

    node.append(name, type, port);

    node.addEventListener("pointerdown", (event) => onNodePointerDown(event, agent.id));
    node.addEventListener("pointermove", onNodePointerMove);
    node.addEventListener("pointerup", onNodePointerUp);
    node.addEventListener("pointercancel", onNodePointerCancel);
    node.addEventListener("dblclick", (event) => {
      if (event.target.closest(".port, .rename-input")) return;
      startRename(agent.id);
    });
    port.addEventListener("pointerdown", (event) => event.stopPropagation());
    port.addEventListener("click", (event) => {
      event.stopPropagation();
      if (state.linkFrom === agent.id) {
        cancelLinking();
      } else if (state.linkFrom !== null) {
        completeLink(agent.id);
      } else {
        startLinking(agent.id);
      }
    });
    return node;
  }

  function renderNodes() {
    const liveIds = new Set(state.graph.agents.map((a) => a.id));
    for (const [id, node] of nodeEls) {
      if (!liveIds.has(id)) {
        node.remove();
        nodeEls.delete(id);
      }
    }
    for (const agent of state.graph.agents) {
      let node = nodeEls.get(agent.id);
      if (!node) {
        node = createNodeEl(agent);
        nodeEls.set(agent.id, node);
        el.nodes.append(node);
      }
      node.style.left = `${agent.x}px`;
      node.style.top = `${agent.y}px`;
      if (state.editing !== agent.id) {
        node.querySelector(".agent-name").textContent = agent.name;
      }
      node.querySelector(".port").setAttribute("aria-label", `Link from ${agent.name}`);
      node.classList.toggle("selected", isSelected("agent", agent.id));
      node.classList.toggle("link-source", state.linkFrom === agent.id);
    }

    let empty = el.nodes.querySelector(".empty-state");
    if (state.graph.agents.length === 0 && !empty) {
      empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "Add an agent from the palette to get started.";
      el.nodes.append(empty);
    } else if (state.graph.agents.length > 0 && empty) {
      empty.remove();
    }
  }

  function renderLinks() {
    el.linkLayer.replaceChildren();
    for (const link of state.graph.links) {
      const from = G.findAgent(state.graph, link.from);
      const to = G.findAgent(state.graph, link.to);
      const d = curve(outPort(from), inPort(to));

      const group = document.createElementNS(SVG_NS, "g");
      group.classList.add("link-group");
      group.classList.toggle("selected", isSelected("link", link.id));

      const hit = document.createElementNS(SVG_NS, "path");
      hit.setAttribute("d", d);
      hit.classList.add("link-hit");
      hit.addEventListener("click", (event) => {
        event.stopPropagation();
        state.linkFrom = null;
        select("link", link.id);
      });

      const line = document.createElementNS(SVG_NS, "path");
      line.setAttribute("d", d);
      line.setAttribute("marker-end", "url(#arrow)");
      line.classList.add("link");

      const title = document.createElementNS(SVG_NS, "title");
      title.textContent = linkLabel(link);

      group.append(hit, line, title);
      el.linkLayer.append(group);
    }
  }

  function renderPending(point) {
    if (state.linkFrom === null || !point) {
      el.pending.setAttribute("d", "");
      return;
    }
    const from = G.findAgent(state.graph, state.linkFrom);
    el.pending.setAttribute("d", curve(outPort(from), point));
  }

  function renderInspector() {
    el.selection.replaceChildren();
    const sel = state.selected;
    if (!sel) {
      el.selection.textContent = "Nothing selected.";
    } else if (sel.kind === "agent") {
      const agent = G.findAgent(state.graph, sel.id);
      const outgoing = state.graph.links.filter((l) => l.from === agent.id);
      const incoming = state.graph.links.filter((l) => l.to === agent.id);
      const name = (id) => G.findAgent(state.graph, id).name;
      appendLine(el.selection, agent.name, agent.type);
      appendLine(el.selection, "Sends to", outgoing.map((l) => name(l.to)).join(", ") || "nobody");
      appendLine(el.selection, "Receives from", incoming.map((l) => name(l.from)).join(", ") || "nobody");
      const rename = document.createElement("button");
      rename.type = "button";
      rename.className = "rename-btn";
      rename.textContent = "Rename";
      rename.addEventListener("click", () => startRename(agent.id));
      el.selection.append(rename, deleteButton("Delete agent"));
    } else {
      const link = state.graph.links.find((l) => l.id === sel.id);
      appendLine(el.selection, "Link", linkLabel(link));
      el.selection.append(deleteButton("Delete link"));
    }

    el.linkCount.textContent = String(state.graph.links.length);
    el.linkList.replaceChildren();
    if (state.graph.links.length === 0) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "No links yet.";
      el.linkList.append(li);
    }
    for (const link of state.graph.links) {
      const li = document.createElement("li");
      li.textContent = linkLabel(link);
      li.classList.toggle("selected", isSelected("link", link.id));
      li.addEventListener("click", () => {
        state.linkFrom = null;
        select("link", link.id);
      });
      el.linkList.append(li);
    }
  }

  function appendLine(parent, label, value) {
    const div = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = label;
    div.append(strong, document.createTextNode(`: ${value}`));
    parent.append(div);
  }

  function deleteButton(label) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "danger";
    button.textContent = label;
    button.addEventListener("click", deleteSelected);
    return button;
  }

  function render() {
    el.canvas.classList.toggle("linking", state.linkFrom !== null);
    renderNodes();
    renderLinks();
    renderPending(state.lastPoint);
    renderInspector();
  }

  // ---------- pointer interaction ----------

  function onNodePointerDown(event, agentId) {
    if (event.button !== 0) return;
    const agent = G.findAgent(state.graph, agentId);
    const start = canvasPoint(event);
    state.drag = {
      id: agentId,
      pointerId: event.pointerId,
      startX: start.x,
      startY: start.y,
      originX: agent.x,
      originY: agent.y,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onNodePointerMove(event) {
    const drag = state.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = canvasPoint(event);
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    event.currentTarget.classList.add("dragging");
    const x = clamp(drag.originX + dx, 0, el.canvas.clientWidth - NODE_W);
    const y = clamp(drag.originY + dy, 0, el.canvas.clientHeight - NODE_H);
    state.graph = G.moveAgent(state.graph, drag.id, x, y);
    // Move only what changed so pointer capture on this node survives.
    event.currentTarget.style.left = `${x}px`;
    event.currentTarget.style.top = `${y}px`;
    renderLinks();
    renderPending(state.lastPoint);
  }

  function onNodePointerUp(event) {
    const drag = state.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    state.drag = null;
    event.currentTarget.classList.remove("dragging");
    if (drag.moved) {
      render();
      return;
    }
    // A press without movement is a click on the agent.
    if (state.linkFrom === drag.id) {
      cancelLinking();
    } else if (state.linkFrom !== null) {
      completeLink(drag.id);
    } else {
      select("agent", drag.id);
    }
  }

  function onNodePointerCancel(event) {
    if (!state.drag || state.drag.pointerId !== event.pointerId) return;
    state.drag = null;
    event.currentTarget.classList.remove("dragging");
    render();
  }

  el.canvas.addEventListener("pointermove", (event) => {
    state.lastPoint = canvasPoint(event);
    if (state.linkFrom !== null) renderPending(state.lastPoint);
  });

  el.canvas.addEventListener("click", (event) => {
    if (event.target.closest(".agent, .link-group")) return;
    if (state.linkFrom !== null) {
      cancelLinking();
    } else {
      clearSelection();
    }
  });

  document.addEventListener("keydown", (event) => {
    // Typing in a field (the rename box) must never delete or deselect agents.
    if (event.target instanceof Element && event.target.closest("input, textarea")) return;
    if (event.key === "Escape") {
      if (state.linkFrom !== null) {
        cancelLinking();
      } else {
        clearSelection();
      }
    } else if ((event.key === "Delete" || event.key === "Backspace") && state.selected) {
      event.preventDefault();
      deleteSelected();
    }
  });

  // ---------- setup ----------

  for (const type of G.AGENT_TYPES) {
    const button = document.createElement("button");
    button.type = "button";
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = TYPE_COLORS[type];
    button.append(swatch, document.createTextNode(type));
    button.addEventListener("click", () => addAgent(type));
    el.palette.append(button);
  }

  el.clear.addEventListener("click", () => {
    state.graph = G.createGraph();
    state.selected = null;
    state.linkFrom = null;
    render();
  });

  // Start with a small example team so there is something to play with.
  const planner = addAgent("Planner", { x: 60, y: 80 });
  const coder = addAgent("Coder", { x: 320, y: 40 });
  const reviewer = addAgent("Reviewer", { x: 320, y: 180 });
  addAgent("Tester", { x: 580, y: 110 });
  state.graph = G.addLink(state.graph, planner.id, coder.id).graph;
  state.graph = G.addLink(state.graph, planner.id, reviewer.id).graph;
  state.graph = G.addLink(state.graph, coder.id, reviewer.id).graph;
  state.selected = null;
  render();
})();

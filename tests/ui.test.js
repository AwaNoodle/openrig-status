// Loads the real index.html in jsdom with a stand-in for the server's
// /api/install and /api/rigs, and checks what the viewer shows.
// Not a browser: no layout, no real pointer capture.
const test = require("node:test");
const { JSDOM, VirtualConsole, ResourceLoader } = require("jsdom");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { EXAMPLE_RIGS } = require("./fixtures/example-rigs.js");

const SITE = path.join(__dirname, "..", "public");
const spec = (name) => JSON.parse(JSON.stringify(EXAMPLE_RIGS.find((r) => r.name === name)));

// jsdom gives file:// pages no localStorage, so serve the site under a pretend origin.
class RepoLoader extends ResourceLoader {
  fetch(url) {
    return Promise.resolve(fs.readFileSync(path.join(SITE, new URL(url).pathname)));
  }
}

const seat = (logicalId, extra = {}) => ({
  logicalId,
  canonicalSessionName: `${logicalId.replace(".", "-")}@rig`,
  nodeKind: "agent",
  runtime: "claude-code",
  sessionStatus: "running",
  startupStatus: "ready",
  lifecycleState: "running",
  needsAttention: false,
  latestError: null,
  pendingWorkCount: 0,
  inProgressWorkCount: 0,
  blockedWorkCount: 0,
  lastActivityAt: "2026-10-28T22:00:00.000Z",
  tmuxAttachCommand: `tmux attach -t ${logicalId.replace(".", "-")}@rig`,
  activity: "idle",
  needsInput: null,
  ...extra,
});

function install() {
  return {
    daemon: { url: "http://host.docker.internal:7433", ok: true, error: null },
    readAt: "2026-10-28T22:59:00.000Z",
    rigs: [
      {
        rigId: "R-starter",
        name: "starter",
        status: "running",
        lifecycleState: "running",
        uptime: "1d 1h",
        nodeCount: 2,
        runningCount: 2,
        attentionCount: 0,
        latestSnapshot: "2m ago",
        spec: spec("starter"),
        specError: null,
        nodes: [seat("dev.build", { activity: "working", inProgressWorkCount: 1 }), seat("dev.review")],
        nodesError: null,
      },
      {
        rigId: "R-kernel",
        name: "kernel",
        status: "running",
        lifecycleState: "attention_required",
        uptime: "1d 1h",
        nodeCount: 4,
        runningCount: 4,
        attentionCount: 1,
        latestSnapshot: "2m ago",
        spec: spec("kernel"),
        specError: null,
        nodes: [
          seat("advisor.lead", { startupStatus: "attention_required", lifecycleState: "attention_required", needsAttention: true, latestError: "Readiness timeout after 30s" }),
          seat("operator.agent", { needsInput: { count: 1, reason: "permission_prompt" } }),
          seat("operator.human", { nodeKind: "infrastructure", runtime: "terminal", activity: "working", sessionStatus: "detached" }),
          // queue.worker has no seat
        ],
        nodesError: null,
      },
      { rigId: "R-broken", name: "broken", status: "running", lifecycleState: "running", nodeCount: 0, runningCount: 0, spec: null, specError: "Cannot read its spec (HTTP 500)", nodes: [], nodesError: null },
    ],
  };
}

function folders() {
  return {
    folders: [
      { id: "library", label: "Spec library", rigs: [], errors: [], truncated: false, error: null },
      {
        id: "builtin",
        label: "Built-in rigs",
        rigs: [
          { path: "launch/factory/rig.yaml", spec: spec("factory") },
          { path: "bad/rig.yaml", spec: { version: "0.2", name: "bad", pods: [{ id: "p", label: "P", members: [{ id: "a", agent_ref: 123, profile: "default", runtime: "codex", cwd: "." }] }] } },
          { path: "odd/rig.yaml", spec: { name: "odd", pods: [{ id: "p" }] } },
        ],
        errors: [{ path: "broken/rig.yaml", error: "YAML error: bad indentation" }],
        truncated: false,
        error: null,
      },
    ],
  };
}

async function load({ installData = install(), folderData = folders(), saved = {}, withFetch = true, viewportWidth = 1600 } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  const responses = { install: installData, rigs: folderData };
  const fetched = [];
  // hold(url) keeps that endpoint's next answers back until the returned
  // release() is called, so tests can order responses without timers.
  const gates = {};
  const hold = (url) => {
    let release;
    gates[url] = new Promise((resolve) => (release = resolve));
    return () => {
      delete gates[url];
      release();
    };
  };
  const dom = new JSDOM(fs.readFileSync(path.join(SITE, "index.html"), "utf8"), {
    url: "http://localhost/index.html",
    runScripts: "dangerously",
    resources: new RepoLoader(),
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: viewportWidth });
      window.Element.prototype.setPointerCapture = function () {};
      window.Element.prototype.scrollTo = function () {};
      window.addEventListener("error", (e) => errors.push(e.message));
      for (const [k, v] of Object.entries(saved)) window.localStorage.setItem(k, v);
      if (withFetch) {
        window.fetch = (url) => {
          fetched.push(url);
          const body = url === "api/install" ? responses.install : url === "api/rigs" ? responses.rigs : null;
          const answer = body ? { ok: true, json: () => Promise.resolve(JSON.parse(JSON.stringify(body))) } : { ok: false, status: 404 };
          return (gates[url] || Promise.resolve()).then(() => answer);
        };
      } else {
        delete window.fetch;
      }
    },
  });
  const w = dom.window;
  await new Promise((resolve) => w.addEventListener("load", resolve));
  await tick();
  const d = w.document;
  const $ = (sel) => d.querySelector(sel);
  const $$ = (sel) => [...d.querySelectorAll(sel)];
  const sidebarButton = (title) => $$(".sidebar button").find((b) => b.title === title || b.title.startsWith(`${title}:`));
  const member = (q) => $(`.member[data-member="${q}"]`);
  return { w, d, $, $$, sidebarButton, member, errors, responses, fetched, hold };
}

const tick = () => new Promise((r) => setTimeout(r, 10));
const realErrors = (errors) => errors.filter((e) => !e.startsWith("Not implemented: navigation"));

test("running rigs are listed with their status and the first one opens", async () => {
  const { w, $, $$, errors, fetched } = await load();
  assert.deepEqual(fetched.sort(), ["api/install", "api/rigs"]);
  assert.match($("#read-at").textContent, /^As of /);
  const running = $$("#running-list button").map((b) => b.textContent);
  assert.equal(running.length, 3);
  assert.match(running[0], /starter.*running · 2\/2 seats running/);
  assert.match(running[1], /kernel.*needs attention · 4\/4 seats running, 1 needs attention/);
  assert.ok($$("#running-list .dot.tone-bad").length === 1, "kernel shows a red dot");

  assert.equal($("#rig-title").textContent, "starter · in OpenRig");
  assert.equal($("#status-badge").textContent, "running");
  assert.equal($$(".pod").length, 1);
  assert.equal($$(".member").length, 2);
  assert.equal($$(".link-group").length, 1);
  assert.match($('.member[data-member="dev.build"] .member-sub').textContent, /working/);
  assert.match($('.member[data-member="dev.review"] .member-sub').textContent, /idle/);

  // Viewer only: nothing to edit.
  assert.equal($$(".port, input, textarea, select").length, 0);
  assert.equal($$("button").some((b) => /New rig|Delete|Duplicate|Add pod/.test(b.textContent)), false);
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

test("seat status, attention and details for a running rig", async () => {
  const { w, d, $, $$, sidebarButton, member, errors } = await load();
  sidebarButton("kernel").click();
  assert.equal($("#rig-title").textContent, "kernel · in OpenRig");
  assert.equal($("#status-badge").textContent, "needs attention");
  assert.ok(member("advisor.lead").classList.contains("tone-bad"));
  assert.match(member("advisor.lead").textContent, /needs attention/);
  assert.match(member("operator.agent").textContent, /waiting for input/);
  assert.match(member("queue.worker").textContent, /no seat/);
  const problems = $("#problems").textContent;
  assert.match(problems, /Needs a look:/);
  assert.match(problems, /advisor\.lead: needs attention – Readiness timeout after 30s/);
  assert.match(problems, /operator\.agent: waiting for input – Stopped at a prompt \(permission prompt\)\./);
  // Review finding 2: stopped seats and members without a seat are listed too.
  assert.match(problems, /operator\.human: detached/);
  assert.match(problems, /queue\.worker: no seat/);

  member("advisor.lead").click();
  const panel = $("#panel").textContent;
  assert.match(panel, /Statusneeds attention/);
  assert.match(panel, /Readiness timeout after 30s/);
  assert.match(panel, /tmux attach -t advisor-lead@rig/);
  assert.match(panel, /Startupattention_required/);

  assert.equal(member("dev.build"), null, "dev.build is not in kernel");
  sidebarButton("starter").click();
  member("dev.build").click();
  assert.match($("#panel").textContent, /Queue work1 in progress/);

  // The rig panel shows the rig's numbers.
  $("#canvas").click();
  assert.match($("#panel").textContent, /Seats2\/2 seats running/);
  assert.match($("#panel").textContent, /Up for1d 1h/);

  // YAML of the running spec.
  $("#tab-yaml").click();
  assert.match($("#panel pre").textContent, /name: starter/);
  assert.match($("#panel").textContent, /recreate this rig/);
  $("#tab-details").click();

  // A rig whose spec could not be read says so.
  sidebarButton("broken").click();
  assert.match($("#empty").textContent, /cannot be drawn: Cannot read its spec \(HTTP 500\)/);
  assert.equal($$(".pod").length, 0);

  d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

test("definitions are listed by folder and checked against the spec rules", async () => {
  const { w, $, $$, sidebarButton, errors } = await load();
  assert.deepEqual($$("#definition-list h3").map((x) => x.textContent), ["Spec library", "Built-in rigs"]);
  assert.match($("#definition-list").textContent, /No rig specs found/);
  assert.match($("#definition-list").textContent, /broken\/rig\.yaml: YAML error: bad indentation/);

  sidebarButton("launch/factory/rig.yaml").click();
  assert.equal($("#rig-title").textContent, "factory · definition in Built-in rigs");
  assert.equal($("#status-badge").textContent, "Valid spec");
  assert.equal($$(".pod").length, 3);
  assert.equal($$(".member").length, 7);
  assert.equal($$(".link-group").length, 11);
  assert.match($('.member[data-member="dev.qa"] .member-sub').textContent, /codex/);

  sidebarButton("bad/rig.yaml").click();
  assert.equal($("#status-badge").textContent, "1 problem");
  assert.match($("#problems").textContent, /OpenRig would refuse this spec:.*agent_ref must be text/);

  sidebarButton("odd/rig.yaml").click();
  assert.equal($("#status-badge").textContent, "Cannot draw");
  assert.match($("#empty").textContent, /Pod p has no members list/);
  $("#tab-yaml").click();
  $("#tab-details").click();
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

test("the page is called OpenRig Status and has no top-bar Refresh button", async () => {
  const { w, d, $, $$ } = await load();
  assert.equal(d.title, "OpenRig Status");
  assert.equal($("h1").textContent, "OpenRig Status");
  assert.equal($("#refresh"), null);
  assert.equal($$(".topbar button").length, 0);
  assert.equal($("#sidebar-status").textContent, "", "the first load is not announced");
  w.close();
});

// A busy icon stays enabled (so it keeps focus) but says it is disabled,
// spins, and marks the list it fills as busy.
const LISTS = { "refresh-running": "running-list", "refresh-definitions": "definition-list" };
const listOf = (button) => button.ownerDocument.getElementById(LISTS[button.id]);
const isBusy = (button) =>
  !button.disabled && button.getAttribute("aria-disabled") === "true" && button.classList.contains("busy") && listOf(button).getAttribute("aria-busy") === "true";
const isIdle = (button) =>
  !button.disabled && !button.hasAttribute("aria-disabled") && !button.classList.contains("busy") && !listOf(button).hasAttribute("aria-busy");

test("the Running rigs refresh icon reads only the install and keeps the open rig and selection", async () => {
  const { w, $, sidebarButton, member, responses, fetched, errors } = await load();
  sidebarButton("kernel").click();
  member("advisor.lead").click();
  const fixed = install();
  const kernel = fixed.rigs.find((r) => r.name === "kernel");
  kernel.lifecycleState = "running";
  kernel.attentionCount = 0;
  kernel.nodes[0] = seat("advisor.lead");
  fixed.readAt = "2026-10-28T23:10:00.000Z";
  responses.install = fixed;

  const icon = $("#refresh-running");
  assert.equal(icon.getAttribute("aria-label"), "Refresh running rigs");
  assert.equal(icon.title, "Refresh running rigs");
  assert.ok(icon.querySelector("svg"), "an inline SVG icon");
  fetched.length = 0;
  icon.click();
  assert.ok(isBusy(icon), "disabled and spinning while it loads");
  assert.ok(isIdle($("#refresh-definitions")), "the other section is not refreshing");
  await tick();
  assert.deepEqual(fetched, ["api/install"], "only this section's endpoint is read");
  assert.ok(isIdle(icon));
  assert.match($("#sidebar-status").textContent, /^Running rigs refreshed at /);
  assert.equal($("#running-body").hidden, false, "refreshing does not collapse the section");
  assert.equal($("#read-at").textContent, `As of ${new w.Date(fixed.readAt).toLocaleTimeString()}`);
  assert.equal($("#rig-title").textContent, "kernel · in OpenRig");
  assert.match($("#panel").textContent, /Statusidle/, "selected seat shows its new status");
  assert.equal(member("advisor.lead").classList.contains("tone-bad"), false);
  assert.equal($("#status-badge").textContent, "running");
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

test("the Definitions refresh icon reads only the definitions and keeps the open rig and selection", async () => {
  const { w, $, sidebarButton, member, responses, fetched, errors } = await load();
  sidebarButton("launch/factory/rig.yaml").click();
  member("dev.qa").click();
  const more = folders();
  more.folders[0].rigs.push({ path: "mine/rig.yaml", spec: spec("starter") });
  responses.rigs = more;

  const icon = $("#refresh-definitions");
  assert.equal(icon.getAttribute("aria-label"), "Refresh definitions");
  assert.ok(icon.querySelector("svg"), "an inline SVG icon");
  fetched.length = 0;
  icon.click();
  assert.ok(isBusy(icon));
  assert.ok(isIdle($("#refresh-running")), "the other section is not refreshing");
  await tick();
  assert.deepEqual(fetched, ["api/rigs"], "only this section's endpoint is read");
  assert.ok(isIdle(icon));
  assert.match($("#sidebar-status").textContent, /^Definitions refreshed at /);
  assert.ok(sidebarButton("mine/rig.yaml"), "the new definition is listed");
  assert.equal($("#rig-title").textContent, "factory · definition in Built-in rigs");
  assert.ok(member("dev.qa").classList.contains("selected"), "the selection is kept");
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

test("a failed section refresh is reported in that section and does not stick", async () => {
  const { w, $, $$, responses, errors } = await load();
  responses.install = null; // the stand-in server answers 404
  $("#refresh-running").click();
  await tick();
  assert.match($("#running-list").textContent, /Could not reach the viewer's server \(HTTP 404\)/);
  assert.equal($("#sidebar-status").textContent, "Running rigs could not be refreshed. Could not reach the viewer's server (HTTP 404).");
  assert.ok(isIdle($("#refresh-running")), "the icon is usable again");
  assert.equal($$("#definition-list button").length, 3, "definitions are unaffected");
  assert.doesNotMatch($("#definition-list").textContent, /Could not reach/);

  responses.install = install();
  $("#refresh-running").click();
  await tick();
  assert.equal($$("#running-list button").length, 3, "a later refresh recovers");
  assert.match($("#sidebar-status").textContent, /^Running rigs refreshed at /);
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

test("a busy refresh icon keeps keyboard focus and ignores more clicks", async () => {
  const { w, d, $, fetched, hold, errors } = await load();
  const icon = $("#refresh-running");
  icon.focus();
  const release = hold("api/install");
  fetched.length = 0;
  icon.click();
  assert.ok(isBusy(icon));
  assert.equal(d.activeElement, icon, "focus stays on the icon");
  icon.click();
  icon.click();
  await tick();
  assert.deepEqual(fetched, ["api/install"], "clicks while busy start nothing");
  assert.ok(isBusy(icon), "still waiting for the held answer");
  release();
  await tick();
  assert.ok(isIdle(icon));
  assert.equal(d.activeElement, icon);
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

// Both sections refreshing at once, answered in each order: neither icon
// sticks, and the open rig and its selection are kept throughout.
for (const first of ["api/install", "api/rigs"]) {
  test(`both sections can refresh at once (${first} answers first)`, async () => {
    const { w, $, sidebarButton, member, hold, responses, fetched, errors } = await load();
    sidebarButton("kernel").click();
    member("advisor.lead").click();
    const fixed = install();
    fixed.rigs.find((r) => r.name === "kernel").nodes[0] = seat("advisor.lead");
    fixed.readAt = "2026-10-28T23:10:00.000Z";
    responses.install = fixed;
    const more = folders();
    more.folders[0].rigs.push({ path: "mine/rig.yaml", spec: spec("starter") });
    responses.rigs = more;

    const icons = { "api/install": $("#refresh-running"), "api/rigs": $("#refresh-definitions") };
    const release = { "api/install": hold("api/install"), "api/rigs": hold("api/rigs") };
    const second = first === "api/install" ? "api/rigs" : "api/install";
    const kept = () => {
      assert.equal($("#rig-title").textContent, "kernel · in OpenRig");
      assert.ok(member("advisor.lead").classList.contains("selected"));
    };

    fetched.length = 0;
    icons["api/install"].click();
    icons["api/rigs"].click();
    await tick();
    assert.deepEqual([...fetched].sort(), ["api/install", "api/rigs"]);
    assert.ok(isBusy(icons["api/install"]) && isBusy(icons["api/rigs"]), "both are loading");

    release[first]();
    await tick();
    assert.ok(isIdle(icons[first]));
    assert.ok(isBusy(icons[second]), "the other refresh is still running");
    kept();

    release[second]();
    await tick();
    assert.ok(isIdle(icons["api/install"]) && isIdle(icons["api/rigs"]), "neither icon sticks");
    kept();
    assert.match($("#panel").textContent, /Statusidle/, "the selected seat shows its new status");
    assert.equal($("#read-at").textContent, `As of ${new w.Date(fixed.readAt).toLocaleTimeString()}`);
    assert.ok(sidebarButton("mine/rig.yaml"), "the new definition is listed");
    assert.deepEqual(realErrors(errors), []);
    w.close();
  });
}

test("Running rigs and Definitions collapse from their headings and stay collapsed after a reload", async () => {
  const { w, $, fetched, errors } = await load();
  const toggle = $("#toggle-running");
  assert.equal(toggle.tagName, "BUTTON", "a native button, so Enter and Space work");
  assert.equal(toggle.getAttribute("aria-controls"), "running-body");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.match(toggle.textContent, /Running rigs/);

  toggle.click();
  assert.equal($("#running-body").hidden, true);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.ok($("#running-section").classList.contains("collapsed"));
  assert.equal(w.localStorage.getItem("openrig-install-viewer.v1.running-collapsed"), "true");
  assert.equal($("#definitions-body").hidden, false, "the other section stays open");

  // The refresh icon still works while collapsed and does not toggle it.
  fetched.length = 0;
  $("#refresh-running").click();
  await tick();
  assert.deepEqual(fetched, ["api/install"]);
  assert.equal($("#running-body").hidden, true);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");

  $("#toggle-definitions").click();
  assert.equal($("#definitions-body").hidden, true);
  assert.equal($("#toggle-definitions").getAttribute("aria-expanded"), "false");
  const saved = {};
  for (const k of ["openrig-install-viewer.v1.running-collapsed", "openrig-install-viewer.v1.definitions-collapsed"]) saved[k] = w.localStorage.getItem(k);
  assert.deepEqual(realErrors(errors), []);
  w.close();

  const again = await load({ saved });
  assert.equal(again.$("#running-body").hidden, true);
  assert.equal(again.$("#definitions-body").hidden, true);
  assert.equal(again.$("#toggle-running").getAttribute("aria-expanded"), "false");
  assert.equal(again.$("#rig-title").textContent, "starter · in OpenRig", "the canvas still shows a rig");
  again.$("#toggle-running").click();
  assert.equal(again.$("#running-body").hidden, false);
  assert.equal(again.$("#toggle-running").getAttribute("aria-expanded"), "true");
  assert.equal(again.w.localStorage.getItem("openrig-install-viewer.v1.running-collapsed"), "false");
  assert.equal(again.$$("#running-list button").length, 3);
  assert.deepEqual(realErrors(again.errors), []);
  again.w.close();
});

test("an unreachable daemon is explained and definitions still show", async () => {
  const down = { daemon: { url: "http://host.docker.internal:7433", ok: false, error: "The OpenRig daemon is not answering. Is it running?" }, readAt: "T", rigs: [] };
  const { w, $, $$, errors } = await load({ installData: down });
  assert.match($("#running-list").textContent, /not answering\. Is it running\?/);
  assert.equal($$("#definition-list button").length, 3);
  assert.equal($("#rig-title").textContent, "factory · definition in Built-in rigs", "falls back to the first definition");
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

test("the last opened rig reopens after a reload; dragging a pod works", async () => {
  const first = await load();
  first.sidebarButton("launch/factory/rig.yaml").click();
  const saved = { "openrig-install-viewer.v1.last": first.w.localStorage.getItem("openrig-install-viewer.v1.last") };
  first.w.close();

  const { w, $, errors } = await load({ saved });
  assert.equal($("#rig-title").textContent, "factory · definition in Built-in rigs");
  const header = $('.pod[data-pod="orch"] .pod-header');
  const pe = (type, x, y) => {
    const ev = new w.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
    Object.defineProperty(ev, "pointerId", { value: 1 });
    return ev;
  };
  const before = $('.pod[data-pod="orch"]').style.left;
  header.dispatchEvent(pe("pointerdown", 100, 100));
  header.dispatchEvent(pe("pointermove", 160, 140));
  header.dispatchEvent(pe("pointerup", 160, 140));
  header.click();
  assert.notEqual($('.pod[data-pod="orch"]').style.left, before);
  assert.equal($(".pod.selected"), null, "a drag does not select");
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

test("opened without the server, the page says how to run it", async () => {
  const { w, $, errors } = await load({ withFetch: false });
  assert.match($("#running-list").textContent, /docker compose up/);
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

const pointer = (w, type, x) => {
  const ev = new w.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 10 });
  Object.defineProperty(ev, "pointerId", { value: 7 });
  return ev;
};

test("the details panel resizes from its left edge and never gets narrower than it starts", async () => {
  const { w, $, errors } = await load();
  const layout = $(".layout");
  const handle = $("#inspector-resize");
  const width = () => layout.style.getPropertyValue("--inspector-width");
  assert.equal(handle.getAttribute("role"), "separator");
  assert.equal(handle.getAttribute("aria-valuemin"), "340");
  assert.equal(handle.getAttribute("aria-valuenow"), "340");
  assert.equal(width(), "340px");

  // Dragging the edge left widens the panel.
  handle.dispatchEvent(pointer(w, "pointerdown", 1000));
  handle.dispatchEvent(pointer(w, "pointermove", 880));
  handle.dispatchEvent(pointer(w, "pointerup", 880));
  assert.equal(width(), "460px");
  assert.equal(handle.getAttribute("aria-valuenow"), "460");
  assert.equal(w.localStorage.getItem("openrig-install-viewer.v1.inspector-width"), "460");

  // Dragging right stops at the starting width.
  handle.dispatchEvent(pointer(w, "pointerdown", 1000));
  handle.dispatchEvent(pointer(w, "pointermove", 1400));
  handle.dispatchEvent(pointer(w, "pointerup", 1400));
  assert.equal(width(), "340px");

  // Dragging far left stops while the rig list and some canvas stay visible.
  handle.dispatchEvent(pointer(w, "pointerdown", 1000));
  handle.dispatchEvent(pointer(w, "pointermove", -2000));
  handle.dispatchEvent(pointer(w, "pointerup", -2000));
  assert.equal(width(), "1000px", "1600 wide window: 240 rig list + 360 canvas left over");

  // Arrow keys resize too; Home goes back to the minimum.
  const key = (k) => handle.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true }));
  key("Home");
  assert.equal(width(), "340px");
  key("ArrowLeft");
  assert.equal(width(), "360px");
  key("ArrowRight");
  key("ArrowRight");
  assert.equal(width(), "340px");
  assert.deepEqual(realErrors(errors), []);
  w.close();
});

test("the details panel collapses to a strip and comes back at its width", async () => {
  const { w, $, errors } = await load();
  const layout = $(".layout");
  $("#inspector-resize").dispatchEvent(new w.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  assert.equal(layout.style.getPropertyValue("--inspector-width"), "360px");

  $("#collapse-inspector").click();
  assert.ok(layout.classList.contains("inspector-collapsed"));
  assert.equal($("#inspector-body").hidden, true);
  assert.equal($("#expand-inspector").hidden, false);
  assert.equal($("#expand-inspector").getAttribute("aria-expanded"), "false");
  assert.equal(w.localStorage.getItem("openrig-install-viewer.v1.inspector-collapsed"), "true");

  // Selecting something while collapsed still works, and shows once reopened.
  $('.member[data-member="dev.build"]').click();
  $("#expand-inspector").click();
  assert.equal(layout.classList.contains("inspector-collapsed"), false);
  assert.equal($("#inspector-body").hidden, false);
  assert.equal(layout.style.getPropertyValue("--inspector-width"), "360px");
  assert.match($("#panel").textContent, /working/);

  // Both choices survive a reload.
  $("#collapse-inspector").click();
  const saved = {};
  for (const k of ["openrig-install-viewer.v1.inspector-width", "openrig-install-viewer.v1.inspector-collapsed"]) saved[k] = w.localStorage.getItem(k);
  w.close();
  const again = await load({ saved });
  assert.ok(again.$(".layout").classList.contains("inspector-collapsed"));
  again.$("#expand-inspector").click();
  assert.equal(again.$(".layout").style.getPropertyValue("--inspector-width"), "360px");
  assert.deepEqual(realErrors(errors), []);
  assert.deepEqual(realErrors(again.errors), []);
  again.w.close();
});

test("a saved width that no longer fits the window is brought back in range", async () => {
  const { w, $ } = await load({ viewportWidth: 1000, saved: { "openrig-install-viewer.v1.inspector-width": "900" } });
  assert.equal($(".layout").style.getPropertyValue("--inspector-width"), "400px", "1000 - 240 - 360");
  w.close();
  const tiny = await load({ viewportWidth: 700, saved: { "openrig-install-viewer.v1.inspector-width": "nonsense" } });
  assert.equal(tiny.$(".layout").style.getPropertyValue("--inspector-width"), "340px", "never below the minimum");
  tiny.w.close();
});

test("the panel's contents scroll, not the panel, so the resize edge stays in place (panel review finding 1)", async () => {
  const { w, $ } = await load();
  // jsdom has no layout; check the rule that decides it: the aside holding
  // the handle must not be the scroll container.
  const css = (sel) => w.getComputedStyle($(sel));
  assert.notEqual(css(".inspector").overflowY, "auto");
  assert.notEqual(css(".inspector").overflowX, "hidden");
  assert.equal(css("#inspector-body").overflowY, "auto");
  w.close();
});

test("Needs a look is only shown for rigs that are running (panel review note 2)", async () => {
  const data = install();
  const starter = data.rigs[0];
  starter.status = "stopped";
  starter.lifecycleState = "stopped";
  starter.runningCount = 0;
  starter.nodes = starter.nodes.map((n) => ({ ...n, sessionStatus: "stopped" }));
  const { w, $, member } = await load({ installData: data });
  assert.equal($("#rig-title").textContent, "starter · in OpenRig");
  assert.equal($("#status-badge").textContent, "stopped");
  assert.match(member("dev.build").textContent, /stopped/, "seats still show their state");
  assert.equal($("#problems").hidden, true, "but a stopped rig is not a list of problems");
  w.close();
});

test("the canvas placeholder is really hidden once a rig is drawn (seen in a real browser)", async () => {
  const { w, $, $$ } = await load();
  assert.ok($$(".pod").length > 0);
  assert.equal($("#empty").hidden, true);
  // The stylesheet must not override [hidden]: .empty-state used display:flex.
  assert.equal(w.getComputedStyle($("#empty")).display, "none");
  w.close();
});

// Loads the real index.html in jsdom and drives the main user paths.
// Not a browser: no layout, no real pointer capture. It catches script
// errors and wiring mistakes between the UI and the model.
const test = require("node:test");
const { JSDOM, VirtualConsole, ResourceLoader } = require("jsdom");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..");
const KEY = "openrig-rig-editor.v1";
const errors = [];

// jsdom gives file:// pages no localStorage, so serve the repo files under a
// pretend http origin instead.
class RepoLoader extends ResourceLoader {
  fetch(url) {
    const file = path.join(REPO, new URL(url).pathname);
    return Promise.resolve(fs.readFileSync(file));
  }
}

async function load(savedStorage, folderResponse) {
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  vc.on("error", (e) => errors.push(String(e)));
  const dom = new JSDOM(fs.readFileSync(path.join(REPO, "index.html"), "utf8"), {
    url: "http://localhost/index.html",
    runScripts: "dangerously",
    resources: new RepoLoader(),
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.confirm = () => true;
      window.Element.prototype.setPointerCapture = function () {};
      window.Element.prototype.scrollTo = function () {};
      window.URL.createObjectURL = () => "blob:x";
      window.URL.revokeObjectURL = () => {};
      window.addEventListener("error", (e) => errors.push(e.message));
      if (folderResponse) {
        // Stands in for server/server.js's /api/rigs.
        window.fetch = (url) => {
          window.fetchedUrl = url;
          return Promise.resolve({ ok: true, json: () => Promise.resolve(JSON.parse(JSON.stringify(folderResponse))) });
        };
      }
      if (savedStorage) for (const [k, v] of Object.entries(savedStorage)) window.localStorage.setItem(k, v);
    },
  });
  await new Promise((resolve) => dom.window.addEventListener("load", resolve));
  return dom.window;
}

const tick = () => new Promise((r) => setTimeout(r, 5));

test("editing journey: view, edit, create, delete and reload rigs", async () => {
  let w = await load();
  const d = w.document;
  const $ = (sel) => d.querySelector(sel);
  const $$ = (sel) => [...d.querySelectorAll(sel)];
  const saved = () => JSON.parse(w.localStorage.getItem(KEY));
  const savedRig = (name) => saved().rigs.find((r) => r.spec.name === name).spec;
  const member = (q) => {
    const [pod] = q.split(".");
    return $$(`.pod[data-pod="${pod}"] .member`).find((m) => m.title.startsWith(q + " "));
  };
  const setField = async (key, value) => {
    const input = $(`#panel [data-key="${key}"]`);
    assert.ok(input, `field ${key} exists`);
    input.value = value;
    input.dispatchEvent(new w.Event("change", { bubbles: true }));
    await tick();
  };
  const toast = () => $("#toast").textContent;

  // 1. Examples are seeded and the first one opens.
  assert.deepEqual($$("#rig-list button").map((b) => b.childNodes[0].textContent), ["starter", "code-review", "research", "pm", "factory", "kernel"]);
  assert.equal($("#rig-title").textContent, "starter");
  assert.equal($("#problem-badge").textContent, "Valid spec");
  assert.equal($$(".pod").length, 1);
  assert.equal($$(".member").length, 2);
  assert.equal($$(".link-group").length, 1);

  // 2. Open factory: 3 pods, 7 members, 11 links (2 pod-local, 9 cross-pod).
  $$("#rig-list button")[4].click();
  assert.equal($("#rig-title").textContent, "factory");
  assert.equal($$(".pod").length, 3);
  assert.equal($$(".member").length, 7);
  assert.equal($$(".link-group").length, 11);

  // 3. Back to starter. Duplicate link is refused; another kind is added.
  $$("#rig-list button")[0].click();
  member("dev.build").querySelector(".port").click();
  assert.ok($("#canvas").classList.contains("linking"));
  member("dev.review").click();
  assert.match(toast(), /already delegates_to/);
  $("#link-kind").value = "can_observe";
  $("#link-kind").dispatchEvent(new w.Event("change"));
  member("dev.review").querySelector(".port").click();
  member("dev.build").click();
  assert.equal($$(".link-group").length, 2);
  assert.deepEqual(savedRig("starter").pods[0].edges.map((e) => e.kind), ["delegates_to", "can_observe"]);
  assert.match($("#panel h3").textContent, /Link/, "new link is selected");

  // 4. Change the link's kind in the inspector.
  await setField("edge-kind", "escalates_to");
  assert.deepEqual(savedRig("starter").pods[0].edges.map((e) => e.kind), ["delegates_to", "escalates_to"]);

  // 5. Delete the selected link with the keyboard.
  d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  assert.equal($$(".link-group").length, 1);

  // 6. Edit a member: label, then rename its id (links follow).
  member("dev.build").click();
  assert.equal($('#panel [data-key="member-id"]').value, "build");
  await setField("member-label", "Builder");
  assert.equal(member("dev.build").querySelector(".member-name").textContent, "Builder");
  await setField("member-id", "impl");
  assert.ok(member("dev.impl"), "renamed member on canvas");
  assert.deepEqual(savedRig("starter").pods[0].edges, [{ kind: "delegates_to", from: "impl", to: "review" }]);
  assert.match($("#panel").textContent, /dev-impl@starter/);
  // Typing Backspace inside a field must not delete the member.
  const idInput = $('#panel [data-key="member-id"]');
  idInput.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
  assert.ok(member("dev.impl"), "Backspace in a field does not delete");

  // 7. Invalid id is refused and the field goes back.
  await setField("member-id", "bad.id");
  assert.match(toast(), /no dots/);
  assert.equal($('#panel [data-key="member-id"]').value, "impl");

  // 8. Terminal runtime hides agent_ref/profile and keeps spec valid.
  await setField("member-runtime", "terminal");
  assert.equal($('#panel [data-key="member-agent-ref"]'), null);
  assert.equal($("#problem-badge").textContent, "Valid spec");
  await setField("member-runtime", "claude-code");
  assert.equal(savedRig("starter").pods[0].members[0].agent_ref, "local:agents/impl");

  // 9. Add a pod and a member, link across pods.
  $("#add-pod").click();
  assert.equal($$(".pod").length, 2);
  // An empty pod is accepted by OpenRig, so it is a note, not a problem.
  assert.equal($("#problem-badge").textContent, "Valid spec");
  assert.match($("#problems").textContent, /Accepted, but probably unfinished:.*has no members yet/);
  await setField("pod-label", "Orchestration");
  // Review finding 1: an id with spaces used to break the canvas.
  await setField("pod-id", " orch ");
  assert.ok($('.pod[data-pod="orch"]'), "trimmed pod is drawn");
  assert.equal($('#panel [data-key="pod-id"]').value, "orch", "pod stays selected under its trimmed id");
  assert.ok(saved().rigs.find((r) => r.spec.name === "starter").layout.orch, "layout uses the trimmed id");
  [...$$("#panel button")].find((b) => b.textContent === "Add member").click();
  await tick();
  await setField("member-id", "lead ");
  assert.equal($('#panel [data-key="member-id"]').value, "lead", "member stays selected under its trimmed id");
  assert.equal($("#problem-badge").textContent, "Valid spec");
  assert.equal($("#problems").hidden, true);
  member("orch.lead").querySelector(".port").click();
  member("dev.impl").click();
  assert.deepEqual(savedRig("starter").edges, [{ kind: "can_observe", from: "orch.lead", to: "dev.impl" }]);

  // 10. Pod rename keeps cross-pod links and layout.
  $('.pod[data-pod="orch"] .pod-header').click();
  await setField("pod-id", "lead-pod");
  assert.deepEqual(savedRig("starter").edges, [{ kind: "can_observe", from: "lead-pod.lead", to: "dev.impl" }]);
  const record = saved().rigs.find((r) => r.spec.name === "starter");
  assert.ok(record.layout["lead-pod"] && !record.layout.orch, "layout key follows the pod id");

  // 11. Drag a pod by its header; the click after the drag does not select it.
  $("#canvas").click();
  const header = $('.pod[data-pod="lead-pod"] .pod-header');
  const before = { ...record.layout["lead-pod"] };
  // jsdom has no PointerEvent; a MouseEvent with a pointerId stands in.
  const pe = (type, x, y) => {
    const ev = new w.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
    Object.defineProperty(ev, "pointerId", { value: 1 });
    return ev;
  };
  header.dispatchEvent(pe("pointerdown", 100, 100));
  header.dispatchEvent(pe("pointermove", 160, 140));
  header.dispatchEvent(pe("pointerup", 160, 140));
  header.click();
  const after = saved().rigs.find((r) => r.spec.name === "starter").layout["lead-pod"];
  assert.deepEqual(after, { x: before.x + 60, y: before.y + 40 });
  assert.equal($(".pod.selected"), null, "drag does not select");

  // 12. YAML tab shows the spec.
  $("#tab-yaml").click();
  const yaml = $("#panel pre").textContent;
  assert.match(yaml, /name: starter/);
  assert.match(yaml, /from: lead-pod.lead/);
  [...$$("#panel button")].find((b) => b.textContent === "Download").click();
  $("#tab-details").click();

  // 13. Rig settings: rename to an existing name is refused.
  $("#canvas").click();
  await setField("rig-name", "factory");
  assert.match(toast(), /already called factory/);
  await setField("rig-name", "my-starter");
  assert.equal($("#rig-title").textContent, "my-starter");
  // Review finding 2: OpenRig refuses culture files outside the rig folder.
  await setField("rig-culture", "../outside.md");
  assert.match(toast(), /relative path/);
  assert.equal(savedRig("my-starter").culture_file, "CULTURE.md");

  // 14. New, duplicate, delete, restore examples.
  $("#new-rig").click();
  await tick();
  assert.equal($("#rig-title").textContent, "new-rig");
  assert.equal($("#problem-badge").textContent, "Valid spec");
  $("#duplicate-rig").click();
  assert.equal($("#rig-title").textContent, "new-rig-copy");
  $("#delete-rig").click();
  assert.ok(!saved().rigs.some((r) => r.spec.name === "new-rig-copy"));
  $("#restore-examples").click();
  assert.ok(saved().rigs.some((r) => r.spec.name === "starter"), "starter example comes back next to my-starter");
  assert.match(toast(), /Added 1 example rig/);

  // 15. Delete a member with the inspector button, then a pod with Delete.
  const names = () => $$("#rig-list button").map((b) => b.childNodes[0].textContent);
  $$("#rig-list button")[names().indexOf("my-starter")].click();
  member("dev.review").click();
  [...$$("#panel button")].find((b) => b.textContent === "Delete member").click();
  assert.equal(member("dev.review"), undefined);
  $('.pod[data-pod="lead-pod"] .pod-header').click();
  d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  assert.equal($$(".pod").length, 1);
  assert.deepEqual(savedRig("my-starter").edges, []);

  // Recheck finding A: deleting the pod a link is being drawn from used to
  // crash every later redraw.
  $$("#rig-list button")[names().indexOf("starter")].click();
  member("dev.build").querySelector(".port").click();
  [...$$("#panel li")].find((li) => li.textContent.startsWith("Project (dev)")).click();
  [...$$("#panel button")].find((b) => b.textContent === "Delete pod").click();
  assert.equal($$(".pod").length, 0);
  assert.equal($("#canvas").classList.contains("linking"), false, "linking ends with its pod");
  assert.deepEqual(errors.filter((e) => !e.startsWith("Not implemented: navigation")), [], "no crash");
  $("#tab-yaml").click();
  assert.match($("#panel pre").textContent, /pods: \[\]/);
  $("#tab-details").click();
  $$("#rig-list button")[names().indexOf("my-starter")].click();

  // Review finding 4: a change saved by another tab shows up here and is
  // kept when this tab saves its own change.
  const other = saved();
  const mine = other.rigs.find((r) => r.spec.name === "my-starter");
  mine.spec.summary = "edited in another tab";
  other.rigs.push({ ...other.rigs[0], id: "other-tab", spec: { ...other.rigs[0].spec, name: "from-other-tab" } });
  w.localStorage.setItem(KEY, JSON.stringify(other));
  w.dispatchEvent(new w.StorageEvent("storage", { key: KEY }));
  assert.ok(names().includes("from-other-tab"), "list shows the other tab's rig");
  $("#canvas").click();
  assert.equal($('#panel [data-key="rig-summary"]').value, "edited in another tab");
  await setField("rig-culture", "culture/CULTURE.md");
  assert.ok(saved().rigs.some((r) => r.spec.name === "from-other-tab"), "this tab's save keeps the other tab's rig");
  assert.equal(savedRig("my-starter").summary, "edited in another tab");

  // 16. Reload: everything persists and the last rig reopens.
  const storageCopy = {};
  for (let i = 0; i < w.localStorage.length; i++) {
    const k = w.localStorage.key(i);
    storageCopy[k] = w.localStorage.getItem(k);
  }
  w.close();
  w = await load(storageCopy);
  assert.equal(w.document.querySelector("#rig-title").textContent, "my-starter");
  assert.equal(w.document.querySelectorAll(".member").length, 1);
  assert.equal(w.document.querySelector(".member .member-name").textContent, "Builder");

  // 17. Corrupted storage recovers to examples with a warning.
  w.close();
  w = await load({ [KEY]: "{oops" });
  assert.match(w.document.querySelector("#storage-status").textContent, /could not be read/);
  assert.equal(w.document.querySelectorAll("#rig-list button").length, 6);
  w.close();

  // jsdom cannot follow the Download link; that is jsdom, not the app.
  const real = errors.filter((e) => e !== "Not implemented: navigation (except hash changes)");
  assert.deepEqual(real, [], "no script errors");
});

test("rigs from mounted folders are listed and open view-only", async () => {
  const { EXAMPLE_RIGS } = require("../rig-examples.js");
  const factory = EXAMPLE_RIGS.find((r) => r.name === "factory");
  const folders = {
    folders: [
      { id: "library", label: "Spec library", rigs: [], errors: [], truncated: false, error: null },
      {
        id: "builtin",
        label: "Built-in rigs",
        rigs: [
          { path: "launch/factory/rig.yaml", spec: factory },
          { path: "odd/rig.yaml", spec: { name: "odd", pods: [{ id: "p" }] } },
          { path: "typo/rig.yaml", spec: { version: "0.2", name: "typo", pods: [{ id: "p", label: "P", members: [{ id: "a", agent_ref: 123, profile: "default", runtime: "codex", cwd: ".", startup: { files: [null] } }] }] } },
          { path: "nameless/rig.yaml", spec: { version: "0.2", pods: [{ id: "p", label: "P", members: [] }] } },
          { path: "dangling/rig.yaml", spec: { version: "0.2", name: "dangling", pods: [{ id: "p", label: "P", members: [{ id: "a", agent_ref: "local:a", profile: "default", runtime: "codex", cwd: "." }], edges: [{ kind: "delegates_to", from: "a", to: "ghost" }] }] } },
        ],
        errors: [{ path: "broken/rig.yaml", error: "YAML error: bad indentation" }],
        truncated: false,
        error: null,
      },
      { id: "gone", label: "Gone", rigs: [], errors: [], truncated: false, error: "Folder not found (is it mounted?)" },
    ],
  };
  errors.length = 0;
  const w = await load(null, folders);
  await tick();
  const d = w.document;
  const $ = (sel) => d.querySelector(sel);
  const $$ = (sel) => [...d.querySelectorAll(sel)];
  assert.equal(w.fetchedUrl, "api/rigs");

  // Sidebar sections.
  assert.deepEqual($$("#folder-list h2").map((x) => x.textContent), ["Spec library", "Built-in rigs", "Gone"]);
  assert.match($("#folder-list").textContent, /No rig specs found/);
  assert.match($("#folder-list").textContent, /broken\/rig.yaml: YAML error: bad indentation/);
  assert.match($("#folder-list").textContent, /Folder not found \(is it mounted\?\)/);

  // Open factory from the folder: drawn, view-only.
  const folderButton = (path) => $$("#folder-list button").find((b) => b.title === path);
  folderButton("launch/factory/rig.yaml").click();
  assert.equal($("#rig-title").textContent, "factory (view only)");
  assert.equal($$(".pod").length, 3);
  assert.equal($$(".member").length, 7);
  assert.equal($$(".link-group").length, 11);
  assert.equal($$(".port").length, 0, "no link ports");
  assert.equal($("#add-pod").disabled, true);
  assert.equal($("#delete-rig").disabled, true);
  assert.match($(".folder-banner").textContent, /Built-in rigs: launch\/factory\/rig.yaml/);
  assert.ok($$("#panel input, #panel textarea").every((i) => i.disabled), "rig fields are disabled");

  // Selecting a member shows its details but nothing can change it.
  const build = $$(".member").find((m) => m.title.startsWith("dev.build "));
  build.click();
  assert.equal($('#panel [data-key="member-id"]').value, "build");
  assert.equal($('#panel [data-key="member-id"]').disabled, true);
  assert.equal($$("#panel button").some((b) => /Delete/.test(b.textContent)), false);
  d.body.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  assert.equal($$(".member").length, 7, "Delete key does nothing");

  // YAML tab works.
  $("#tab-yaml").click();
  assert.match($("#panel pre").textContent, /name: factory/);
  assert.match($("#panel").textContent, /Comments and formatting in the file are not shown/);
  $("#tab-details").click();

  // A link to a missing member is listed as a problem and not drawn.
  folderButton("dangling/rig.yaml").click();
  assert.equal($$(".link-group").length, 0);
  assert.match($("#problems").textContent, /does not exist/);

  // A file that cannot be drawn says why instead of crashing.
  folderButton("odd/rig.yaml").click();
  assert.equal($("#problem-badge").textContent, "Cannot draw");
  assert.match($("#empty").textContent, /Pod p has no members list/);
  $("#tab-yaml").click();
  $("#tab-details").click();

  // Docker review finding 1: typed-wrong values are listed, not a frozen page.
  folderButton("typo/rig.yaml").click();
  assert.equal($("#rig-title").textContent, "typo (view only)");
  assert.equal($$(".member").length, 1);
  assert.match($("#problems").textContent, /agent_ref must be text/);
  assert.match($("#problems").textContent, /each startup file needs a path/);
  $$(".member")[0].click();
  assert.equal($('#panel [data-key="member-id"]').value, "a");

  // Docker review finding 4: copying a file with no name gives the copy one.
  folderButton("nameless/rig.yaml").click();
  [...$$("#panel button")].find((b) => b.textContent === "Make an editable copy").click();
  assert.equal($("#rig-title").textContent, "imported-rig");

  // Make an editable copy: factory already exists in the browser, so the copy is renamed.
  folderButton("launch/factory/rig.yaml").click();
  [...$$("#panel button")].find((b) => b.textContent === "Make an editable copy").click();
  assert.equal($("#rig-title").textContent, "factory-copy");
  assert.ok($$(".port").length > 0, "the copy is editable");
  const saved = JSON.parse(w.localStorage.getItem("openrig-rig-editor.v1"));
  assert.ok(saved.rigs.some((r) => r.spec.name === "factory-copy"));

  // The last opened folder rig reopens after a reload.
  folderButton("launch/factory/rig.yaml").click();
  const storageCopy = {};
  for (let i = 0; i < w.localStorage.length; i++) storageCopy[w.localStorage.key(i)] = w.localStorage.getItem(w.localStorage.key(i));
  w.close();
  const w2 = await load(storageCopy, folders);
  await tick();
  assert.equal(w2.document.querySelector("#rig-title").textContent, "factory (view only)");
  w2.close();

  assert.deepEqual(errors.filter((e) => !e.startsWith("Not implemented: navigation")), [], "no script errors");
});

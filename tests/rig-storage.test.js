const test = require("node:test");
const assert = require("node:assert/strict");
const { createStore, STORAGE_KEY, BACKUP_KEY } = require("../rig-storage.js");

const EXAMPLES = [
  { version: "0.2", name: "one", pods: [{ id: "p", label: "P", members: [], edges: [] }], edges: [] },
  { version: "0.2", name: "two", pods: [{ id: "p", label: "P", members: [], edges: [] }], edges: [] },
];

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
  };
}

function makeStore(storage) {
  let n = 0;
  return createStore({ storage, examples: EXAMPLES, now: () => "T", makeId: () => `id${++n}` });
}

test("the first load seeds the examples and saves them", () => {
  const storage = memoryStorage();
  const store = makeStore(storage);
  assert.deepEqual(store.list().map((r) => r.spec.name), ["one", "two"]);
  assert.deepEqual(JSON.parse(storage.data[STORAGE_KEY]).rigs.map((r) => r.id), ["id1", "id2"]);
  assert.deepEqual(store.status, { persistent: true, recovered: false });
});

test("changes survive a reload", () => {
  const storage = memoryStorage();
  const store = makeStore(storage);
  const created = store.create({ ...EXAMPLES[0], name: "three" }, { p: { x: 1, y: 2 } });
  store.save("id1", { spec: { ...EXAMPLES[0], name: "renamed" } });
  store.remove("id2");
  const reloaded = makeStore(storage);
  assert.deepEqual(reloaded.list().map((r) => [r.id, r.spec.name]), [
    ["id1", "renamed"],
    [created.id, "three"],
  ]);
  assert.deepEqual(reloaded.get(created.id).layout, { p: { x: 1, y: 2 } });
});

test("returned records are copies, so callers cannot change the store by accident", () => {
  const store = makeStore(memoryStorage());
  store.list()[0].spec.name = "hacked";
  store.get("id1").spec.name = "hacked";
  assert.equal(store.get("id1").spec.name, "one");
});

test("unreadable saved data is backed up and replaced with the examples", () => {
  const storage = memoryStorage({ [STORAGE_KEY]: "{not json" });
  const store = makeStore(storage);
  assert.equal(store.status.recovered, true);
  assert.equal(storage.data[`${BACKUP_KEY}.T`], "{not json");
  assert.deepEqual(store.list().map((r) => r.spec.name), ["one", "two"]);
});

test("saved data of the wrong shape is treated as unreadable", () => {
  const storage = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ rigs: [{ id: "x" }] }) });
  assert.equal(makeStore(storage).status.recovered, true);
});

test("blocked storage falls back to memory and reports it", () => {
  const throwing = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("SecurityError");
    },
  };
  const store = makeStore(throwing);
  assert.equal(store.status.persistent, false);
  store.create({ ...EXAMPLES[0], name: "three" });
  assert.deepEqual(store.list().map((r) => r.spec.name), ["one", "two", "three"]);
  assert.equal(makeStore(null).status.persistent, false);
});

test("a full storage stops persisting but keeps working", () => {
  const storage = memoryStorage();
  const store = makeStore(storage);
  storage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  store.create({ ...EXAMPLES[0], name: "big" });
  assert.equal(store.status.persistent, false);
  assert.equal(store.list().length, 3);
});

test("restoreExamples adds back only missing examples and never overwrites", () => {
  const store = makeStore(memoryStorage());
  store.save("id1", { spec: { ...EXAMPLES[0], summary: "edited" } });
  store.remove("id2");
  assert.equal(store.restoreExamples(), 1);
  assert.equal(store.restoreExamples(), 0);
  assert.deepEqual(store.list().map((r) => [r.spec.name, r.spec.summary || null]), [
    ["one", "edited"],
    ["two", null],
  ]);
});

test("nameTaken ignores the record being renamed", () => {
  const store = makeStore(memoryStorage());
  assert.equal(store.nameTaken("one", "id2"), true);
  assert.equal(store.nameTaken("one", "id1"), false);
});

test("two tabs sharing storage do not delete each other's work (review finding 4)", () => {
  const storage = memoryStorage();
  const tabA = makeStore(storage);
  let n = 100;
  const tabB = createStore({ storage, examples: EXAMPLES, now: () => "T", makeId: () => `b${++n}` });
  const made = tabA.create({ ...EXAMPLES[0], name: "made-in-tab-a" });
  tabB.save("id1", { layout: { p: { x: 5, y: 5 } } });
  tabB.create({ ...EXAMPLES[0], name: "made-in-tab-b" });
  tabA.remove("id2");
  const names = JSON.parse(storage.data[STORAGE_KEY]).rigs.map((r) => r.spec.name);
  assert.deepEqual(names, ["one", "made-in-tab-a", "made-in-tab-b"]);
  assert.deepEqual(makeStore(storage).get("id1").layout, { p: { x: 5, y: 5 } });
  assert.ok(tabB.get(made.id), "tab B sees tab A's rig after its own write");
  tabB.refresh();
  assert.equal(tabB.get("id2"), null, "refresh picks up tab A's delete");
});

test("saving a rig another tab deleted puts it back instead of losing the edit", () => {
  const storage = memoryStorage();
  const tabA = makeStore(storage);
  const tabB = createStore({ storage, examples: EXAMPLES, now: () => "T", makeId: () => "x" });
  tabA.remove("id1");
  tabB.save("id1", { spec: { ...EXAMPLES[0], summary: "kept" } });
  assert.equal(makeStore(storage).get("id1").spec.summary, "kept");
});

test("each recovery keeps its own backup", () => {
  let clock = 0;
  const storage = memoryStorage({ [STORAGE_KEY]: "{first" });
  const opts = { storage, examples: EXAMPLES, now: () => `T${++clock}` };
  createStore(opts);
  storage.data[STORAGE_KEY] = "{second";
  createStore(opts);
  const backups = Object.keys(storage.data).filter((k) => k.startsWith(BACKUP_KEY)).map((k) => storage.data[k]);
  assert.deepEqual(backups.sort(), ["{first", "{second"]);
});

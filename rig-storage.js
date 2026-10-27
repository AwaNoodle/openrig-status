// Saves rigs in browser storage (localStorage) under one key. Each record is
// { id, spec, layout, updatedAt }; layout holds pod positions and is not part
// of the spec. The first load seeds the example rigs.
//
// Every change re-reads storage and applies just that change before writing,
// so two open tabs do not wipe out each other's rigs. If storage is missing,
// blocked or full, the store keeps working in memory and says so through
// `persistent`. If the saved data is unreadable it is kept under a
// timestamped backup key and the examples are loaded instead (`recovered`).
(function (root) {
  "use strict";

  const STORAGE_KEY = "openrig-rig-editor.v1";
  const BACKUP_KEY = `${STORAGE_KEY}.unreadable`;

  const clone = (value) => JSON.parse(JSON.stringify(value));

  function createStore({ storage, examples, now = () => new Date().toISOString(), makeId }) {
    let counter = 0;
    const newId = makeId || (() => `rig-${Date.now().toString(36)}-${(counter++).toString(36)}`);
    const status = { persistent: Boolean(storage), recovered: false };
    const fresh = (spec) => ({ id: newId(), spec: clone(spec), layout: {}, updatedAt: now() });

    function isValid(data) {
      return (
        data &&
        Array.isArray(data.rigs) &&
        data.rigs.every((r) => r && typeof r.id === "string" && r.spec && Array.isArray(r.spec.pods))
      );
    }

    // Returns { state: "missing" | "ok" | "unreadable", rigs, raw }.
    function read() {
      if (!status.persistent) return { state: "unavailable" };
      let raw;
      try {
        raw = storage.getItem(STORAGE_KEY);
      } catch (err) {
        status.persistent = false;
        return { state: "unavailable" };
      }
      if (raw === null) return { state: "missing" };
      try {
        const data = JSON.parse(raw);
        if (isValid(data)) return { state: "ok", rigs: data.rigs };
      } catch (err) {
        // handled below
      }
      return { state: "unreadable", raw };
    }

    function write(next) {
      if (!status.persistent) return;
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, rigs: next }));
      } catch (err) {
        status.persistent = false;
      }
    }

    function backup(raw) {
      try {
        storage.setItem(`${BACKUP_KEY}.${now()}`, raw);
      } catch (err) {
        status.persistent = false;
      }
    }

    function load() {
      const saved = read();
      if (saved.state === "ok") return saved.rigs;
      if (saved.state === "unreadable") {
        status.recovered = true;
        backup(saved.raw);
      }
      const seeded = examples.map(fresh);
      write(seeded);
      return seeded;
    }

    let records = load();

    // Applies one change to the latest saved list (or to memory when the
    // saved list cannot be read) and saves the result.
    function change(fn) {
      const saved = read();
      const base = saved.state === "ok" ? saved.rigs : records;
      records = fn(clone(base));
      write(records);
    }

    return {
      status,
      // Re-reads storage, e.g. after another tab changed it.
      refresh() {
        const saved = read();
        if (saved.state === "ok") records = saved.rigs;
      },
      list() {
        return clone(records);
      },
      get(id) {
        const record = records.find((r) => r.id === id);
        return record ? clone(record) : null;
      },
      nameTaken(name, exceptId) {
        return records.some((r) => r.id !== exceptId && r.spec.name === name);
      },
      create(spec, layout = {}) {
        const record = { ...fresh(spec), layout: clone(layout) };
        change((list) => [...list, record]);
        return clone(record);
      },
      // Saves a rig. If another tab deleted it meanwhile, it is put back
      // rather than losing this edit.
      save(id, { spec, layout }) {
        const known = records.find((r) => r.id === id);
        let saved = null;
        change((list) => {
          const current = list.find((r) => r.id === id) || known;
          if (!current) return list;
          saved = {
            ...current,
            spec: spec ? clone(spec) : current.spec,
            layout: layout ? clone(layout) : current.layout,
            updatedAt: now(),
          };
          return list.some((r) => r.id === id) ? list.map((r) => (r.id === id ? saved : r)) : [...list, saved];
        });
        return saved ? clone(saved) : null;
      },
      remove(id) {
        change((list) => list.filter((r) => r.id !== id));
      },
      // Adds back any example whose name is not in the list; never overwrites.
      restoreExamples() {
        let added = 0;
        change((list) => {
          const missing = examples.filter((spec) => !list.some((r) => r.spec.name === spec.name));
          added = missing.length;
          return [...list, ...missing.map(fresh)];
        });
        return added;
      },
    };
  }

  const api = { STORAGE_KEY, BACKUP_KEY, createStore };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.RigStorage = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);

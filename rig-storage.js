// Saves rigs in browser storage (localStorage) under one key. Each record is
// { id, spec, layout, updatedAt }; layout holds pod positions and is not part
// of the spec. The first load seeds the example rigs. If storage is missing,
// blocked or full, the store keeps working in memory and says so through
// `persistent`; if the saved data is unreadable it is kept under a backup key
// and the examples are loaded instead (`recovered`).
(function (root) {
  "use strict";

  const STORAGE_KEY = "openrig-rig-editor.v1";
  const BACKUP_KEY = `${STORAGE_KEY}.unreadable`;

  const clone = (value) => JSON.parse(JSON.stringify(value));

  function createStore({ storage, examples, now = () => new Date().toISOString(), makeId }) {
    let counter = 0;
    const newId = makeId || (() => `rig-${Date.now().toString(36)}-${(counter++).toString(36)}`);
    const status = { persistent: true, recovered: false };
    let records = load();

    function seedRecords() {
      return examples.map((spec) => ({ id: newId(), spec: clone(spec), layout: {}, updatedAt: now() }));
    }

    function read() {
      try {
        return storage ? storage.getItem(STORAGE_KEY) : null;
      } catch (err) {
        status.persistent = false;
        return null;
      }
    }

    function isValid(data) {
      return (
        data &&
        Array.isArray(data.rigs) &&
        data.rigs.every((r) => r && typeof r.id === "string" && r.spec && Array.isArray(r.spec.pods))
      );
    }

    function load() {
      if (!storage) status.persistent = false;
      const raw = read();
      if (raw === null) {
        const seeded = seedRecords();
        write(seeded);
        return seeded;
      }
      try {
        const data = JSON.parse(raw);
        if (isValid(data)) return data.rigs;
      } catch (err) {
        // fall through to recovery
      }
      status.recovered = true;
      try {
        storage.setItem(BACKUP_KEY, raw);
      } catch (err) {
        status.persistent = false;
      }
      const seeded = seedRecords();
      write(seeded);
      return seeded;
    }

    function write(next) {
      if (!status.persistent) return;
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, rigs: next }));
      } catch (err) {
        status.persistent = false;
      }
    }

    return {
      status,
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
        const record = { id: newId(), spec: clone(spec), layout: clone(layout), updatedAt: now() };
        records = [...records, record];
        write(records);
        return clone(record);
      },
      save(id, { spec, layout }) {
        const index = records.findIndex((r) => r.id === id);
        if (index === -1) return null;
        const current = records[index];
        const record = {
          ...current,
          spec: spec ? clone(spec) : current.spec,
          layout: layout ? clone(layout) : current.layout,
          updatedAt: now(),
        };
        records = records.map((r, i) => (i === index ? record : r));
        write(records);
        return clone(record);
      },
      remove(id) {
        records = records.filter((r) => r.id !== id);
        write(records);
      },
      // Adds back any example whose name is not in the list; never overwrites.
      restoreExamples() {
        const missing = examples.filter((spec) => !records.some((r) => r.spec.name === spec.name));
        const added = missing.map((spec) => ({ id: newId(), spec: clone(spec), layout: {}, updatedAt: now() }));
        records = [...records, ...added];
        write(records);
        return added.length;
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

// Small YAML writer for rig specs: plain objects, arrays, strings, numbers,
// booleans and null, in the key order given. Strings are left bare only when
// that is unambiguous; anything else is written as a double-quoted (JSON)
// string, which YAML reads back as the same string.
(function (root) {
  "use strict";

  const PLAIN = /^[A-Za-z_][A-Za-z0-9_./-]*$/;
  const RESERVED = /^(true|false|yes|no|on|off|null|y|n)$/i;

  function scalar(value) {
    if (value === null || value === undefined) return "null";
    if (typeof value === "boolean" || typeof value === "number") return String(value);
    const text = String(value);
    return PLAIN.test(text) && !RESERVED.test(text) ? text : JSON.stringify(text);
  }

  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const isEmpty = (v) => (Array.isArray(v) ? v.length === 0 : isObject(v) && Object.keys(v).length === 0);
  const inline = (v) => (Array.isArray(v) ? "[]" : isObject(v) ? "{}" : scalar(v));

  function writeObject(obj, indent, lines) {
    const pad = " ".repeat(indent);
    for (const [key, value] of Object.entries(obj)) {
      if (value === undefined) continue;
      if ((Array.isArray(value) || isObject(value)) && !isEmpty(value)) {
        lines.push(`${pad}${scalar(key)}:`);
        if (Array.isArray(value)) writeArray(value, indent + 2, lines);
        else writeObject(value, indent + 2, lines);
      } else {
        lines.push(`${pad}${scalar(key)}: ${inline(value)}`);
      }
    }
  }

  function writeArray(arr, indent, lines) {
    const pad = " ".repeat(indent);
    for (const item of arr) {
      if (isObject(item) && !isEmpty(item)) {
        // First key goes on the dash line; the rest line up under it.
        const nested = [];
        writeObject(item, indent + 2, nested);
        nested[0] = `${pad}- ${nested[0].slice(indent + 2)}`;
        lines.push(...nested);
      } else if (Array.isArray(item) && !isEmpty(item)) {
        lines.push(`${pad}-`);
        writeArray(item, indent + 2, lines);
      } else {
        lines.push(`${pad}- ${inline(item)}`);
      }
    }
  }

  function toYaml(value) {
    const lines = [];
    if (isObject(value)) writeObject(value, 0, lines);
    else if (Array.isArray(value)) writeArray(value, 0, lines);
    else lines.push(scalar(value));
    return lines.join("\n") + "\n";
  }

  const api = { toYaml };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.RigYaml = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);

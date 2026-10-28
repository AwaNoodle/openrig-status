// Finds OpenRig rig specs in a folder tree. A YAML file counts as a rig
// spec when it parses to an object with a `pods` list; agent specs, compose
// files and other YAML are skipped. Files whose name starts with "rig"
// (rig.yaml, rig-claude-only.yaml) or ends in .rig.yaml are reported when
// they cannot be parsed, so a broken spec is visible instead of missing.
// Symlinks, hidden folders and node_modules are not followed.
"use strict";

const fs = require("fs/promises");
const path = require("path");
const YAML = require("yaml");

const LIMITS = { maxDepth: 12, maxFiles: 2000, maxBytes: 1024 * 1024 };

const looksLikeRigFile = (name) => /^rig.*\.ya?ml$/i.test(name) || /\.rig\.ya?ml$/i.test(name);
const isRigSpec = (doc) => doc !== null && typeof doc === "object" && !Array.isArray(doc) && Array.isArray(doc.pods);

async function scanFolder(root, limits = LIMITS) {
  const rigs = [];
  const errors = [];
  let files = 0;
  let truncated = false;
  const rel = (full) => path.relative(root, full).split(path.sep).join("/");

  async function readOne(full, name) {
    const stat = await fs.stat(full);
    if (stat.size > limits.maxBytes) {
      if (looksLikeRigFile(name)) errors.push({ path: rel(full), error: "File is too large to read" });
      return;
    }
    const text = await fs.readFile(full, "utf8");
    let doc;
    try {
      doc = YAML.parse(text);
    } catch (err) {
      if (looksLikeRigFile(name)) errors.push({ path: rel(full), error: `YAML error: ${err.message.split("\n")[0]}` });
      return;
    }
    if (isRigSpec(doc)) rigs.push({ path: rel(full), spec: doc });
  }

  async function walk(dir, depth) {
    if (depth > limits.maxDepth || truncated) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (dir === root) throw err;
      errors.push({ path: rel(dir), error: `Cannot read folder (${err.code || err.message})` });
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && !entry.name.startsWith(".")) await walk(full, depth + 1);
      } else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
        if (++files > limits.maxFiles) {
          truncated = true;
          return;
        }
        try {
          await readOne(full, entry.name);
        } catch (err) {
          errors.push({ path: rel(full), error: `Cannot read file (${err.code || err.message})` });
        }
      }
    }
  }

  await walk(root, 0);
  return { rigs, errors, truncated };
}

// RIG_FOLDERS is a JSON list of { id, label, path }.
function parseFolderConfig(raw) {
  if (!raw) return [];
  const list = JSON.parse(raw);
  if (!Array.isArray(list)) throw new Error("RIG_FOLDERS must be a JSON list");
  const ids = new Set();
  return list.map((f, i) => {
    if (!f || typeof f.id !== "string" || !/^[a-z0-9-]+$/.test(f.id)) throw new Error(`RIG_FOLDERS[${i}].id must be lowercase letters, digits or -`);
    if (ids.has(f.id)) throw new Error(`RIG_FOLDERS id ${f.id} is used twice`);
    ids.add(f.id);
    if (typeof f.path !== "string" || !path.isAbsolute(f.path)) throw new Error(`RIG_FOLDERS[${i}].path must be an absolute path`);
    return { id: f.id, label: typeof f.label === "string" && f.label ? f.label : f.id, path: f.path };
  });
}

async function scanFolders(folders, limits) {
  const result = [];
  for (const folder of folders) {
    try {
      result.push({ id: folder.id, label: folder.label, ...(await scanFolder(folder.path, limits)), error: null });
    } catch (err) {
      const reason = err.code === "ENOENT" ? "Folder not found (is it mounted?)" : `Cannot read folder (${err.code || err.message})`;
      result.push({ id: folder.id, label: folder.label, rigs: [], errors: [], truncated: false, error: reason });
    }
  }
  return result;
}

module.exports = { LIMITS, scanFolder, scanFolders, parseFolderConfig };

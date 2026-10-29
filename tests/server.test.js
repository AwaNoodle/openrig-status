const test = require("node:test");
const http = require("http");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { scanFolder, scanFolders, parseFolderConfig } = require("../server/rig-folders.js");
const { createServer, APP_FILES } = require("../server/server.js");

const SITE = path.join(__dirname, "..", "public");

function tempTree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rig-folders-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return root;
}

const RIG = (name) => `version: "0.2"\nname: ${name}\npods:\n  - id: dev\n    label: Dev\n    members: []\n`;

test("scanFolder finds rig specs at any depth and skips other YAML", async () => {
  const root = tempTree({
    "launch/starter/rig.yaml": RIG("starter"),
    "launch/kernel/rig-claude-only.yaml": RIG("kernel-claude"),
    "launch/kernel/agents/lead/agent.yaml": "name: lead\nprofiles: {}\n",
    "launch/secrets/compose.yaml": "services:\n  vault: {}\n",
    "team.yml": RIG("team"),
    "notes.md": "# not yaml",
  });
  const { rigs, errors, truncated } = await scanFolder(root);
  assert.deepEqual(rigs.map((r) => [r.path, r.spec.name]), [
    ["launch/kernel/rig-claude-only.yaml", "kernel-claude"],
    ["launch/starter/rig.yaml", "starter"],
    ["team.yml", "team"],
  ]);
  assert.deepEqual(errors, []);
  assert.equal(truncated, false);
});

test("broken rig files are reported; broken non-rig YAML is ignored", async () => {
  const root = tempTree({
    "a/rig.yaml": "pods: [\n",
    "b/other.yaml": "key: [\n",
  });
  const { rigs, errors } = await scanFolder(root);
  assert.equal(rigs.length, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].path, "a/rig.yaml");
  assert.match(errors[0].error, /^YAML error/);
});

test("hidden folders, node_modules and symlinks are not followed", async () => {
  const root = tempTree({
    ".git/rig.yaml": RIG("hidden"),
    "node_modules/pkg/rig.yaml": RIG("dep"),
    "real/rig.yaml": RIG("real"),
  });
  fs.symlinkSync(path.join(root, "real"), path.join(root, "loop"));
  fs.symlinkSync(root, path.join(root, "real", "back-to-root"));
  const { rigs } = await scanFolder(root);
  assert.deepEqual(rigs.map((r) => r.path), ["real/rig.yaml"]);
});

test("limits stop a huge folder from being read in full", async () => {
  const files = {};
  for (let i = 0; i < 5; i++) files[`r${i}/rig.yaml`] = RIG(`r${i}`);
  files["big/rig.yaml"] = RIG("big") + "# " + "x".repeat(2000) + "\n";
  const root = tempTree(files);
  const result = await scanFolder(root, { maxDepth: 12, maxFiles: 3, maxBytes: 1000 });
  assert.equal(result.truncated, true);
  assert.ok(result.rigs.length <= 3);
  const bigOnly = await scanFolder(tempTree({ "rig.yaml": files["big/rig.yaml"] }), { maxDepth: 12, maxFiles: 10, maxBytes: 1000 });
  assert.deepEqual(bigOnly.errors, [{ path: "rig.yaml", error: "File is too large to read" }]);
});

test("scanFolders reports a missing folder instead of failing", async () => {
  const root = tempTree({ "rig.yaml": RIG("one") });
  const result = await scanFolders([
    { id: "here", label: "Here", path: root },
    { id: "gone", label: "Gone", path: path.join(root, "does-not-exist") },
  ]);
  assert.deepEqual(result.map((f) => [f.id, f.rigs.length, f.error]), [
    ["here", 1, null],
    ["gone", 0, "Folder not found (is it mounted?)"],
  ]);
});

test("parseFolderConfig validates RIG_FOLDERS", () => {
  assert.deepEqual(parseFolderConfig(undefined), []);
  assert.deepEqual(parseFolderConfig('[{"id":"library","path":"/rigs/library"}]'), [
    { id: "library", label: "library", path: "/rigs/library" },
  ]);
  assert.throws(() => parseFolderConfig('{"id":"x"}'), /JSON list/);
  assert.throws(() => parseFolderConfig('[{"id":"Bad Id","path":"/x"}]'), /lowercase/);
  assert.throws(() => parseFolderConfig('[{"id":"a","path":"relative"}]'), /absolute/);
  assert.throws(() => parseFolderConfig('[{"id":"a","path":"/x"},{"id":"a","path":"/y"}]'), /twice/);
});

async function withServer(folders, fn) {
  const server = createServer({ appDir: SITE, folders });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("server serves the app files and the scanned rigs", async () => {
  const root = tempTree({ "starter/rig.yaml": RIG("starter") });
  await withServer([{ id: "library", label: "Library", path: root }], async (base) => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
    assert.match(await page.text(), /<title>OpenRig Status<\/title>/);
    for (const route of Object.keys(APP_FILES)) {
      assert.equal((await fetch(`${base}${route}`)).status, 200, route);
    }
    const api = await (await fetch(`${base}/api/rigs`)).json();
    assert.deepEqual(api.folders.map((f) => [f.id, f.label, f.rigs.map((r) => r.spec.name)]), [["library", "Library", ["starter"]]]);
  });
});

test("server refuses anything outside the app file list", async () => {
  await withServer([], async (base) => {
    for (const route of ["/package.json", "/server/server.js", "/../etc/passwd", "/%2e%2e/package.json", "/tests/ui.test.js", "/node_modules/yaml/package.json"]) {
      assert.equal((await fetch(`${base}${route}`)).status, 404, route);
    }
    assert.equal((await fetch(`${base}/api/rigs`, { method: "POST" })).status, 405);
    assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { ok: true });
  });
});

test("server refuses requests for other host names (DNS rebinding, Docker review finding 2)", async () => {
  await withServer([], async (base) => {
    const port = new URL(base).port;
    const get = (host) =>
      new Promise((resolve, reject) => {
        http.get({ host: "127.0.0.1", port, path: "/api/rigs", headers: { Host: host } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        }).on("error", reject);
      });
    assert.equal(await get(`127.0.0.1:${port}`), 200);
    assert.equal(await get(`localhost:${port}`), 200);
    assert.equal(await get(`[::1]:${port}`), 200);
    assert.equal(await get("localhost"), 200);
    assert.equal(await get(`evil.example:${port}`), 421);
    assert.equal(await get("127.0.0.1.evil.example"), 421);
    // Node's client fills in an empty Host, so send a request with none by hand.
    const noHost = await new Promise((resolve) => {
      const socket = require("net").connect(Number(port), "127.0.0.1", () => socket.write("GET /api/rigs HTTP/1.0\r\n\r\n"));
      socket.once("data", (data) => {
        socket.end();
        resolve(data.toString().split("\r\n")[0]);
      });
    });
    assert.equal(noHost, "HTTP/1.1 421 Misdirected Request");
  });
});

test("server reports the local install from the daemon", async () => {
  const daemonServer = http.createServer((req, res) => {
    if (req.url === "/api/ps") return res.end(JSON.stringify([{ rigId: "R1", name: "starter", status: "running" }]));
    if (req.url === "/api/rigs/R1/spec") return res.end('version: "0.2"\nname: starter\npods: []\n');
    if (req.url === "/api/rigs/R1/nodes") return res.end("[]");
    res.writeHead(404).end();
  });
  await new Promise((resolve) => daemonServer.listen(0, "127.0.0.1", resolve));
  const daemonUrl = `http://127.0.0.1:${daemonServer.address().port}`;
  const server = createServer({ appDir: SITE, folders: [], daemonUrl });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const install = await (await fetch(`http://127.0.0.1:${server.address().port}/api/install`)).json();
    assert.equal(install.daemon.ok, true);
    assert.deepEqual(install.rigs.map((r) => [r.name, r.spec.name]), [["starter", "starter"]]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => daemonServer.close(resolve));
  }
});

// Serves the rig viewer, the rig definitions found in the configured folders
// (/api/rigs) and the rigs the local OpenRig daemon has (/api/install).
// Read-only: it never writes to the folders or changes the daemon. Both are
// read again on each request, so reloading or refreshing shows the current state.
"use strict";

const http = require("http");
const fs = require("fs/promises");
const path = require("path");
const { scanFolders, parseFolderConfig } = require("./rig-folders.js");
const { readInstall } = require("./daemon.js");

const APP_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/rig-model.js": ["rig-model.js", "text/javascript; charset=utf-8"],
  "/rig-yaml.js": ["rig-yaml.js", "text/javascript; charset=utf-8"],
  "/rig-layout.js": ["rig-layout.js", "text/javascript; charset=utf-8"],
  "/rig-status.js": ["rig-status.js", "text/javascript; charset=utf-8"],
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
};

// Only answer requests addressed to this machine by name. A web page that
// points its own domain at 127.0.0.1 (DNS rebinding) sends its domain in Host
// and is refused, so it cannot read the mounted specs.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLocalHost(header) {
  if (typeof header !== "string" || header === "") return false;
  const match = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(header.toLowerCase());
  return Boolean(match) && LOCAL_HOSTS.has(match[1]);
}

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { "Content-Type": type, ...SECURITY_HEADERS, ...extra });
  res.end(body);
}

function createServer({ appDir, folders, limits, daemonUrl }) {
  return http.createServer(async (req, res) => {
    if (!isLocalHost(req.headers.host)) {
      return send(res, 421, "text/plain; charset=utf-8", "Open the editor at http://127.0.0.1 or http://localhost");
    }
    const method = req.method || "GET";
    if (method !== "GET" && method !== "HEAD") {
      return send(res, 405, "text/plain; charset=utf-8", "Method not allowed", { Allow: "GET, HEAD" });
    }
    let pathname;
    try {
      pathname = new URL(req.url, "http://localhost").pathname;
    } catch (err) {
      return send(res, 400, "text/plain; charset=utf-8", "Bad request");
    }
    try {
      if (pathname === "/api/health") {
        return send(res, 200, "application/json", JSON.stringify({ ok: true }), { "Cache-Control": "no-store" });
      }
      if (pathname === "/api/install") {
        const result = await readInstall(daemonUrl);
        return send(res, 200, "application/json", JSON.stringify(result), { "Cache-Control": "no-store" });
      }
      if (pathname === "/api/rigs") {
        const result = await scanFolders(folders, limits);
        return send(res, 200, "application/json", JSON.stringify({ folders: result }), { "Cache-Control": "no-store" });
      }
      const file = APP_FILES[pathname];
      if (!file) return send(res, 404, "text/plain; charset=utf-8", "Not found");
      const body = await fs.readFile(path.join(appDir, file[0]));
      return send(res, 200, file[1], method === "HEAD" ? undefined : body, { "Cache-Control": "no-cache" });
    } catch (err) {
      console.error(err);
      return send(res, 500, "text/plain; charset=utf-8", "Server error");
    }
  });
}

if (require.main === module) {
  const folders = parseFolderConfig(process.env.RIG_FOLDERS);
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || "0.0.0.0";
  const daemonUrl = process.env.OPENRIG_DAEMON_URL || "";
  const server = createServer({ appDir: path.join(__dirname, "..", "public"), folders, daemonUrl });
  server.listen(port, host, () => {
    console.log(`Rig editor on http://${host}:${port}`);
    for (const f of folders) console.log(`  ${f.label}: ${f.path}`);
    console.log(`  OpenRig daemon: ${daemonUrl || "(not set)"}`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

module.exports = { createServer, APP_FILES };

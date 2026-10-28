// Reads the rigs the local OpenRig daemon has, with each rig's topology and
// its seats' status. Read-only GET requests; nothing is changed.
//
// From inside Docker the daemon is reached at host.docker.internal. The
// daemon only answers requests addressed to localhost or an IP address (see
// OpenRig's docs/reference/browser-access.md), so a host name is resolved to
// its IP first and the daemon is addressed by that IP.
"use strict";

const dns = require("dns/promises");
const http = require("http");
const net = require("net");
const YAML = require("yaml");

const MAX_BYTES = 5 * 1024 * 1024;

// Only these fields are passed on to the page. The daemon also returns
// resume tokens, resume commands and captured pane text, which stay here.
const RIG_FIELDS = ["rigId", "name", "status", "lifecycleState", "uptime", "nodeCount", "runningCount", "activeCount", "attentionCount", "latestSnapshot"];
const NODE_FIELDS = [
  "logicalId",
  "canonicalSessionName",
  "nodeKind",
  "runtime",
  "model",
  "sessionStatus",
  "startupStatus",
  "lifecycleState",
  "needsAttention",
  "latestError",
  "pendingWorkCount",
  "inProgressWorkCount",
  "blockedWorkCount",
  "lastActivityAt",
  "tmuxAttachCommand",
];

function pick(source, fields) {
  const result = {};
  for (const field of fields) if (source && source[field] !== undefined) result[field] = source[field];
  return result;
}

function pickNode(node) {
  const result = pick(node, NODE_FIELDS);
  const activity = node && node.activityState;
  result.activity = activity && typeof activity.display === "string" ? activity.display : null;
  const needsInput = activity && activity.needsInput;
  result.needsInput = needsInput && needsInput.count > 0 ? { count: needsInput.count, reason: needsInput.reason || null } : null;
  return result;
}

async function resolveBase(daemonUrl, lookup) {
  const url = new URL(daemonUrl);
  if (url.protocol !== "http:") throw new Error("OPENRIG_DAEMON_URL must start with http://");
  const port = Number(url.port || 80);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) || host === "localhost") return { host, port };
  const { address } = await lookup(host);
  return { host: address, port };
}

function get(base, path, timeoutMs) {
  return new Promise((resolve, reject) => {
    // agent: false gives each request its own connection, so a daemon
    // restart never leaves a stale pooled socket behind.
    const req = http.get({ host: base.host, port: base.port, path, timeout: timeoutMs, agent: false, headers: { Accept: "application/json, text/yaml" } }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          req.destroy(new Error("response too large"));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
      // A daemon that restarts mid-answer closes the socket without an
      // 'end' or 'error'; without this the request would wait forever.
      const closedEarly = () => reject(new Error("the daemon closed the connection before answering in full"));
      res.on("close", () => {
        if (!res.complete) closedEarly();
      });
      res.on("error", closedEarly);
    });
    req.on("timeout", () => req.destroy(new Error(`no answer within ${timeoutMs / 1000}s`)));
    req.on("error", reject);
  });
}

function describeFailure(daemonUrl, err) {
  if (err.code === "ECONNREFUSED") return `The OpenRig daemon is not answering at ${daemonUrl}. Is it running? (rig daemon start)`;
  if (err.code === "ENOTFOUND" || err.code === "EAI_AGAIN") return `Cannot find the host in ${daemonUrl}`;
  return `Cannot read the OpenRig daemon at ${daemonUrl}: ${err.message}`;
}

async function getJson(base, path, timeoutMs) {
  const res = await get(base, path, timeoutMs);
  if (res.status !== 200) throw new Error(`${path} answered HTTP ${res.status}${res.status === 403 ? " (the daemon refused this address)" : ""}`);
  return JSON.parse(res.body);
}

async function readRig(base, rig, timeoutMs) {
  const id = encodeURIComponent(rig.rigId);
  const result = { ...pick(rig, RIG_FIELDS), spec: null, specError: null, nodes: [], nodesError: null };
  const [spec, nodes] = await Promise.allSettled([
    get(base, `/api/rigs/${id}/spec`, timeoutMs).then((res) => {
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      return YAML.parse(res.body);
    }),
    getJson(base, `/api/rigs/${id}/nodes`, timeoutMs),
  ]);
  if (spec.status === "fulfilled") result.spec = spec.value;
  else result.specError = `Cannot read its spec (${spec.reason.message})`;
  if (nodes.status === "fulfilled" && Array.isArray(nodes.value)) result.nodes = nodes.value.map(pickNode);
  else result.nodesError = `Cannot read its seats (${nodes.status === "rejected" ? nodes.reason.message : "unexpected answer"})`;
  return result;
}

async function readInstall(daemonUrl, { timeoutMs = 5000, now = () => new Date().toISOString(), lookup = dns.lookup } = {}) {
  const readAt = now();
  if (!daemonUrl) return { daemon: { url: null, ok: false, error: "OPENRIG_DAEMON_URL is not set" }, readAt, rigs: [] };
  try {
    const base = await resolveBase(daemonUrl, lookup);
    const list = await getJson(base, "/api/ps", timeoutMs);
    if (!Array.isArray(list)) throw new Error("/api/ps did not return a list");
    const rigs = await Promise.all(list.filter((r) => r && typeof r.rigId === "string").map((r) => readRig(base, r, timeoutMs)));
    return { daemon: { url: daemonUrl, ok: true, error: null }, readAt, rigs };
  } catch (err) {
    return { daemon: { url: daemonUrl, ok: false, error: describeFailure(daemonUrl, err) }, readAt, rigs: [] };
  }
}

module.exports = { readInstall, NODE_FIELDS, RIG_FIELDS };

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { readInstall } = require("../server/daemon.js");

const STARTER_YAML = `version: "0.2"
name: starter
pods:
  - id: dev
    label: Project
    members:
      - id: build
        agent_ref: path:/agents/implementer
        profile: default
        runtime: claude-code
        cwd: /work
    edges: []
edges: []
`;

const NODE = {
  logicalId: "dev.build",
  canonicalSessionName: "dev-build@starter",
  nodeKind: "agent",
  runtime: "claude-code",
  model: null,
  sessionStatus: "running",
  startupStatus: "ready",
  lifecycleState: "running",
  needsAttention: false,
  latestError: null,
  pendingWorkCount: 1,
  inProgressWorkCount: 0,
  blockedWorkCount: 0,
  lastActivityAt: "2026-10-28T22:00:00.000Z",
  tmuxAttachCommand: "tmux attach -t dev-build@starter",
  resumeToken: "secret-token",
  resumeCommand: "claude --resume secret-token",
  agentActivity: { state: "running", evidence: "pane text that may hold anything" },
  activityState: { activity: "working", display: "working", needsInput: { count: 0, reason: null } },
};

// A stand-in for the OpenRig daemon's read routes.
async function fakeDaemon(routes) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ path: req.url, host: req.headers.host, method: req.method });
    const route = routes[req.url];
    if (!route) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(route.status || 200, { "Content-Type": route.type || "application/json" });
    res.end(typeof route.body === "string" ? route.body : JSON.stringify(route.body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((r) => server.close(r)) };
}

const PS = [{ rigId: "R1", name: "starter", status: "running", lifecycleState: "running", uptime: "1d", nodeCount: 1, runningCount: 1, activeCount: 1, attentionCount: 0, latestSnapshot: "2m ago", periodicSnapshotActive: true }];

test("readInstall returns each rig's spec and its seats, with only safe fields", async () => {
  const daemon = await fakeDaemon({
    "/api/ps": { body: PS },
    "/api/rigs/R1/spec": { body: STARTER_YAML, type: "text/yaml" },
    "/api/rigs/R1/nodes": { body: [NODE] },
  });
  try {
    const result = await readInstall(daemon.url, { now: () => "T" });
    assert.deepEqual(result.daemon, { url: daemon.url, ok: true, error: null });
    assert.equal(result.readAt, "T");
    assert.equal(result.rigs.length, 1);
    const rig = result.rigs[0];
    assert.equal(rig.name, "starter");
    assert.equal("periodicSnapshotActive" in rig, false);
    assert.equal(rig.spec.pods[0].members[0].agent_ref, "path:/agents/implementer");
    const node = rig.nodes[0];
    assert.equal(node.activity, "working");
    assert.equal(node.needsInput, null);
    assert.equal(node.tmuxAttachCommand, "tmux attach -t dev-build@starter");
    for (const secret of ["resumeToken", "resumeCommand", "agentActivity", "activityState"]) {
      assert.equal(secret in node, false, `${secret} is not passed on`);
    }
    assert.doesNotMatch(JSON.stringify(result), /secret-token|pane text/);
    assert.ok(daemon.seen.every((r) => r.method === "GET"), "read-only");
  } finally {
    await daemon.close();
  }
});

test("needs-input is passed on when a seat is waiting", async () => {
  const waiting = { ...NODE, activityState: { display: "needs input", needsInput: { count: 1, reason: "permission_prompt" } } };
  const daemon = await fakeDaemon({
    "/api/ps": { body: PS },
    "/api/rigs/R1/spec": { body: STARTER_YAML },
    "/api/rigs/R1/nodes": { body: [waiting] },
  });
  try {
    const node = (await readInstall(daemon.url)).rigs[0].nodes[0];
    assert.deepEqual(node.needsInput, { count: 1, reason: "permission_prompt" });
  } finally {
    await daemon.close();
  }
});

test("a rig whose spec or seats cannot be read is still listed with the reason", async () => {
  const daemon = await fakeDaemon({
    "/api/ps": { body: PS },
    "/api/rigs/R1/spec": { status: 500, body: "boom" },
    "/api/rigs/R1/nodes": { body: "not json{" },
  });
  try {
    const rig = (await readInstall(daemon.url)).rigs[0];
    assert.equal(rig.spec, null);
    assert.match(rig.specError, /HTTP 500/);
    assert.deepEqual(rig.nodes, []);
    assert.match(rig.nodesError, /Cannot read its seats/);
  } finally {
    await daemon.close();
  }
});

test("a refused or missing daemon is reported, not thrown", async () => {
  const refusing = await fakeDaemon({ "/api/ps": { status: 403, body: { error: "untrusted_host" } } });
  const forbidden = await readInstall(refusing.url);
  await refusing.close();
  assert.equal(forbidden.daemon.ok, false);
  assert.match(forbidden.daemon.error, /HTTP 403 \(the daemon refused this address\)/);

  const gone = await readInstall(refusing.url); // closed: nothing listens there now
  assert.match(gone.daemon.error, /not answering .* Is it running\?/);
  assert.deepEqual(gone.rigs, []);

  assert.match((await readInstall(undefined)).daemon.error, /OPENRIG_DAEMON_URL is not set/);
  assert.match((await readInstall("https://127.0.0.1:1")).daemon.error, /must start with http/);
});

test("a host name is resolved and the daemon is addressed by its IP", async () => {
  const daemon = await fakeDaemon({ "/api/ps": { body: [] } });
  try {
    const port = new URL(daemon.url).port;
    const looked = [];
    const lookup = async (name) => {
      looked.push(name);
      return { address: "127.0.0.1", family: 4 };
    };
    const result = await readInstall(`http://host.docker.internal:${port}`, { lookup });
    assert.equal(result.daemon.ok, true);
    assert.deepEqual(looked, ["host.docker.internal"]);
    assert.equal(daemon.seen[0].host, `127.0.0.1:${port}`, "the daemon sees an IP, which it accepts");
    await readInstall(`http://localhost:${port}`, { lookup });
    assert.deepEqual(looked, ["host.docker.internal"], "localhost is not looked up");
  } finally {
    await daemon.close();
  }
});

test("a daemon that drops the connection mid-answer is reported, not waited on forever (review finding 1)", async () => {
  const net = require("net");
  // Sends headers and part of a body, then closes the socket.
  const server = net.createServer((socket) => {
    socket.once("data", () => {
      socket.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n[{\"rigId\":");
      setTimeout(() => socket.destroy(), 20);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const started = Date.now();
    const result = await readInstall(`http://127.0.0.1:${server.address().port}`, { timeoutMs: 5000 });
    assert.ok(Date.now() - started < 2000, "settles as soon as the connection closes");
    assert.equal(result.daemon.ok, false);
    assert.match(result.daemon.error, /closed the connection/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

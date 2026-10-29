const test = require("node:test");
const assert = require("node:assert/strict");
const { seatStatus, rigStatus } = require("../public/rig-status.js");

const seat = (extra = {}) => ({ sessionStatus: "running", startupStatus: "ready", lifecycleState: "running", needsAttention: false, activity: "idle", needsInput: null, ...extra });

test("seat status follows the most important signal first", () => {
  assert.deepEqual(seatStatus(seat()), { label: "idle", tone: "ok", detail: null });
  assert.deepEqual(seatStatus(seat({ activity: "working" })), { label: "working", tone: "busy", detail: null });
  assert.deepEqual(seatStatus(seat({ needsInput: { count: 1, reason: "permission_prompt" } })), {
    label: "waiting for input",
    tone: "warn",
    detail: "Stopped at a prompt (permission prompt).",
  });
  // Values seen on the kernel rig in this install.
  assert.deepEqual(
    seatStatus(seat({ startupStatus: "attention_required", lifecycleState: "attention_required", needsAttention: true, latestError: "Readiness timeout after 30s" })),
    { label: "needs attention", tone: "bad", detail: "Readiness timeout after 30s" }
  );
  // Review finding 2: a dead seat that OpenRig flags still reads as needing attention.
  assert.deepEqual(seatStatus(seat({ sessionStatus: "detached", needsAttention: true })), { label: "needs attention", tone: "bad", detail: "Session detached." });
  assert.deepEqual(seatStatus(seat({ sessionStatus: "exited", lifecycleState: "attention_required", latestError: "Pane closed" })), { label: "needs attention", tone: "bad", detail: "Pane closed" });
  assert.deepEqual(seatStatus(seat({ sessionStatus: "detached" })), { label: "detached", tone: "off", detail: null });
  assert.deepEqual(seatStatus(seat({ startupStatus: "starting" })), { label: "starting", tone: "warn", detail: null });
  assert.equal(seatStatus(seat({ activity: null })).label, "running");
  assert.equal(seatStatus(undefined).label, "no seat");
});

test("rig status summarises its seats", () => {
  assert.deepEqual(rigStatus({ status: "running", lifecycleState: "running", nodeCount: 2, runningCount: 2, attentionCount: 0 }), {
    label: "running",
    tone: "ok",
    summary: "2/2 seats running",
  });
  assert.deepEqual(rigStatus({ status: "running", lifecycleState: "attention_required", nodeCount: 4, runningCount: 4, attentionCount: 1 }), {
    label: "needs attention",
    tone: "bad",
    summary: "4/4 seats running, 1 needs attention",
  });
  assert.equal(rigStatus({ status: "running", lifecycleState: "running", nodeCount: 3, runningCount: 1, attentionCount: 0 }).tone, "warn");
  assert.deepEqual(rigStatus({ status: "stopped", lifecycleState: "stopped", nodeCount: 2, runningCount: 0 }), {
    label: "stopped",
    tone: "off",
    summary: "0/2 seats running",
  });
});

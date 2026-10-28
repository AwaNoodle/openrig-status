// Turns the status fields the OpenRig daemon reports for a seat or a rig
// into one short label and a tone for colouring: ok, busy, warn, bad, off.
(function (root) {
  "use strict";

  const humanize = (value) => String(value).replace(/_/g, " ");

  // `node` is a seat as passed on by server/daemon.js, or undefined when the
  // spec lists a member the daemon has no seat for.
  function seatStatus(node) {
    if (!node) return { label: "no seat", tone: "off", detail: "OpenRig has no seat for this member." };
    const running = !node.sessionStatus || node.sessionStatus === "running";
    // Attention comes first: a dead seat OpenRig has flagged must not read
    // as a quiet grey "stopped".
    if (node.lifecycleState === "attention_required" || node.needsAttention) {
      const detail = node.latestError || (running ? null : `Session ${humanize(node.sessionStatus)}.`);
      return { label: "needs attention", tone: "bad", detail };
    }
    if (!running) {
      return { label: humanize(node.sessionStatus), tone: "off", detail: node.latestError || null };
    }
    if (node.needsInput) {
      const reason = node.needsInput.reason ? ` (${humanize(node.needsInput.reason)})` : "";
      return { label: "waiting for input", tone: "warn", detail: `Stopped at a prompt${reason}.` };
    }
    if (node.startupStatus && node.startupStatus !== "ready") {
      return { label: humanize(node.startupStatus), tone: "warn", detail: null };
    }
    if (node.activity === "working") return { label: "working", tone: "busy", detail: null };
    if (node.activity === "idle") return { label: "idle", tone: "ok", detail: null };
    return { label: node.activity ? humanize(node.activity) : "running", tone: "ok", detail: null };
  }

  function rigStatus(rig) {
    const seats = rig.nodeCount || 0;
    const running = rig.runningCount || 0;
    const attention = rig.attentionCount || 0;
    let label = rig.lifecycleState ? humanize(rig.lifecycleState) : rig.status || "unknown";
    let tone = "ok";
    if (rig.lifecycleState === "attention_required" || attention > 0) {
      label = "needs attention";
      tone = "bad";
    } else if (rig.status && rig.status !== "running") {
      tone = "off";
    } else if (running < seats) {
      tone = "warn";
    }
    const summary = `${running}/${seats} seats running${attention ? `, ${attention} need${attention === 1 ? "s" : ""} attention` : ""}`;
    return { label, tone, summary };
  }

  const api = { seatStatus, rigStatus };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.RigStatus = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);

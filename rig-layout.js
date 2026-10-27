// Geometry for the rig canvas. Pods are boxes the person can drag; members
// sit in a single column inside their pod, so only pod positions are stored.
(function (root) {
  "use strict";

  const POD_W = 220;
  const POD_HEADER = 44;
  const POD_PAD = 14;
  const NODE_W = POD_W - POD_PAD * 2;
  const NODE_H = 52;
  const NODE_GAP = 10;
  const MARGIN = 40;
  const POD_GAP = 70;

  function podSize(pod) {
    const rows = Math.max(1, pod.members.length);
    return { w: POD_W, h: POD_HEADER + rows * NODE_H + (rows - 1) * NODE_GAP + POD_PAD };
  }

  function memberRect(podPos, index) {
    return {
      x: podPos.x + POD_PAD,
      y: podPos.y + POD_HEADER + index * (NODE_H + NODE_GAP),
      w: NODE_W,
      h: NODE_H,
    };
  }

  function overlaps(a, b, gap) {
    return !(a.x + a.w + gap <= b.x || b.x + b.w + gap <= a.x || a.y + a.h + gap <= b.y || b.y + b.h + gap <= a.y);
  }

  // First spot, scanning rows top-left to bottom-right, where a box of
  // `size` keeps `gap` from every rect in `taken`. Falls back to a cascade
  // inside `width` when nothing is free.
  function findFreeSlot(taken, size, { width, height = Infinity, gap = 30, step = 20 }) {
    const maxX = Math.max(MARGIN, width - size.w - MARGIN);
    const maxY = Number.isFinite(height) ? Math.max(MARGIN, height - size.h - MARGIN) : MARGIN + 4000;
    for (let y = MARGIN; y <= maxY; y += step) {
      for (let x = MARGIN; x <= maxX; x += step) {
        const box = { x, y, w: size.w, h: size.h };
        if (taken.every((r) => !overlaps(box, r, gap))) return { x, y };
      }
    }
    const offset = MARGIN + taken.length * step;
    return { x: Math.min(maxX, offset), y: Math.min(maxY, offset) };
  }

  // Returns a layout with a position for every pod: kept positions stay,
  // pods without one are laid out left to right, wrapping at `width`.
  function completeLayout(rig, layout, width) {
    const result = {};
    const taken = [];
    for (const pod of rig.pods) {
      const pos = layout && layout[pod.id];
      if (pos) {
        result[pod.id] = { x: pos.x, y: pos.y };
        taken.push({ x: pos.x, y: pos.y, ...podSize(pod) });
      }
    }
    let cursorX = MARGIN;
    let cursorY = MARGIN;
    let rowHeight = 0;
    for (const pod of rig.pods) {
      if (result[pod.id]) continue;
      const size = podSize(pod);
      if (cursorX > MARGIN && cursorX + size.w > width - MARGIN) {
        cursorX = MARGIN;
        cursorY += rowHeight + POD_GAP;
        rowHeight = 0;
      }
      let pos = { x: cursorX, y: cursorY };
      if (taken.some((r) => overlaps({ ...pos, ...size }, r, 20))) {
        pos = findFreeSlot(taken, size, { width });
      }
      result[pod.id] = pos;
      taken.push({ ...pos, ...size });
      cursorX = pos.x + size.w + POD_GAP;
      rowHeight = Math.max(rowHeight, size.h);
    }
    return result;
  }

  const api = {
    POD_W,
    POD_HEADER,
    NODE_W,
    NODE_H,
    podSize,
    memberRect,
    findFreeSlot,
    completeLayout,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.RigLayout = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);

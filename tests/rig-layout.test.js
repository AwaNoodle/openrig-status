const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../public/rig-layout.js");
const { EXAMPLE_RIGS } = require("./fixtures/example-rigs.js");

function rects(rig, layout) {
  return rig.pods.map((p) => ({ id: p.id, x: layout[p.id].x, y: layout[p.id].y, ...L.podSize(p) }));
}

function overlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

test("pod height grows with its members and members stack inside it", () => {
  const pod = { members: [{}, {}, {}] };
  const size = L.podSize(pod);
  const last = L.memberRect({ x: 0, y: 0 }, 2);
  assert.ok(last.y + last.h < size.h, "last member fits inside the pod");
  assert.ok(last.x + last.w < size.w);
  assert.equal(L.podSize({ members: [] }).h, L.podSize({ members: [{}] }).h, "an empty pod keeps room for one row");
});

test("completeLayout places every example's pods without overlap at several widths", () => {
  for (const width of [500, 900, 1400]) {
    for (const rig of EXAMPLE_RIGS) {
      const all = rects(rig, L.completeLayout(rig, {}, width));
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          assert.equal(overlap(all[i], all[j]), false, `${rig.name} @${width}: ${all[i].id} overlaps ${all[j].id}`);
        }
      }
    }
  }
});

test("completeLayout keeps saved positions and fits new pods around them", () => {
  const rig = EXAMPLE_RIGS.find((r) => r.name === "factory");
  // The saved position sits exactly where the first new pod would go.
  const layout = L.completeLayout(rig, { review: { x: 40, y: 40 } }, 1400);
  assert.deepEqual(layout.review, { x: 40, y: 40 });
  const all = rects(rig, layout);
  for (const other of all.filter((r) => r.id !== "review")) {
    assert.equal(overlap(other, all.find((r) => r.id === "review")), false, other.id);
  }
});

test("findFreeSlot avoids taken rects", () => {
  const taken = [{ x: 40, y: 40, w: 200, h: 200 }];
  const slot = L.findFreeSlot(taken, { w: 100, h: 100 }, { width: 800 });
  assert.equal(overlap({ ...slot, w: 100, h: 100 }, taken[0]), false);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { toYaml } = require("../public/rig-yaml.js");
const { EXAMPLE_RIGS } = require("./fixtures/example-rigs.js");

test("the starter example matches the shipped layout", () => {
  const starter = EXAMPLE_RIGS.find((r) => r.name === "starter");
  assert.equal(
    toYaml({ ...starter, summary: "Short." }),
    [
      'version: "0.2"',
      "name: starter",
      "summary: Short.",
      "culture_file: CULTURE.md",
      "pods:",
      "  - id: dev",
      "    label: Project",
      "    members:",
      "      - id: build",
      '        agent_ref: "local:../../../agents/development/implementer"',
      "        runtime: claude-code",
      "        profile: default",
      '        cwd: "."',
      "        startup:",
      "          files:",
      "            - path: guidance/lead-first-move.md",
      "              delivery_hint: send_text",
      "              required: true",
      "      - id: review",
      '        agent_ref: "local:../../../agents/development/qa"',
      "        runtime: codex",
      "        model: gpt-6-astra",
      "        profile: default",
      '        cwd: "."',
      "    edges:",
      "      - kind: delegates_to",
      "        from: build",
      "        to: review",
      "edges: []",
      "",
    ].join("\n")
  );
});

test("strings that YAML would misread are quoted", () => {
  const out = toYaml({ a: "true", b: "1.5", c: "x: y", d: "# no", e: "", f: "line\nbreak", g: "plain-id_1.ok", h: "No" });
  assert.equal(
    out,
    ['a: "true"', 'b: "1.5"', 'c: "x: y"', 'd: "# no"', 'e: ""', 'f: "line\\nbreak"', "g: plain-id_1.ok", 'h: "No"', ""].join(
      "\n"
    )
  );
});

test("booleans, numbers, empty collections and nested lists", () => {
  assert.equal(
    toYaml({ on: true, count: 3, list: [], map: {}, applies_on: ["fresh_start", "restore"] }),
    ['"on": true', "count: 3", "list: []", "map: {}", "applies_on:", "  - fresh_start", "  - restore", ""].join("\n")
  );
});

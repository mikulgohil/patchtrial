import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { digest, suite } from "../src/contracts.ts";
import { request } from "../src/models.ts";
import { importReviewer } from "../src/agentos/importer.ts";
import {
  builtins,
  enabled,
  profileAt,
  registryCommand,
  revisions,
} from "../src/agentos/registry.ts";

const fixture = "profiles/example-reviewer.md";
const content = readFileSync(fixture, "utf8");
function temp(t: TestContext) {
  const dir = mkdtempSync("registry-tests-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = dir + "/store";
  const run = (...args: string[]) => registryCommand(args, root);
  return { root, run, path: dir + "/reviewer.md" };
}

test("frozen built-ins match the adapter and credited Agency Agents definition", () => {
  const [general, agency, boundary, repair] = builtins();
  assert.deepEqual(
    [general.id, agency.id, boundary.id, repair.id],
    ["general-reviewer", "agency-code-reviewer", "boundary-reviewer", "repair"],
  );
  assert.equal(repair.instruction, request(suite[0], "repair").system);
  assert.equal(repair.role, "repair");
  const { digest: hash, ...original } = agency;
  assert.deepEqual(
    importReviewer("profiles/agency/engineering-code-reviewer.md"),
    original,
  );
  assert.equal(hash, digest(original));
  assert.equal(agency.license, "MIT");
  assert.equal(
    agency.source.gitBlob,
    "fb93291f4b94a8d5687aa1cc0d05741c3352dd22",
  );
  assert.equal(
    agency.source.licenseGitBlob,
    "3710b176c88358b2848672612f4dd7c1ade9372c",
  );
  assert.match(
    readFileSync("profiles/agency/LICENSE", "utf8"),
    /Copyright \(c\) 2025 Michael Sitarzewski/,
  );
  assert.match(agency.instruction, /Testing — Are the important paths tested/);
  assert.doesNotMatch(
    agency.instruction,
    /Review Comment Format|Identity & Memory|DROP TABLE/,
  );
  assert.throws(() => agency.capabilities.push("write"));
});

test("local importer accepts bounded plain data and ignores descriptive sections", (t) => {
  const { path } = temp(t);
  const definition = importReviewer(fixture);
  assert.deepEqual(definition.capabilities, ["review"]);
  assert.equal(definition.role, "reviewer");
  assert.doesNotMatch(
    definition.instruction,
    /Communication Style|descriptive section/,
  );
  writeFileSync(
    path,
    content
      .replace("## Instructions", "## 🎯 Your Core Mission")
      .replace("description:", "color: blue\nemoji: 🧭\ndescription:"),
  );
  assert.equal(importReviewer(path).instruction, definition.instruction);
  for (const value of [
    "tools: [shell, write]",
    "role: repair",
    "id: general-reviewer",
    "name: Duplicate",
    "capabilities: write",
    "description: !!js/function",
    "vibe: &anchor x",
    "color: *anchor",
    "color: |",
    "  color: red",
  ]) {
    writeFileSync(path, content.replace("name: Unit", value + "\nname: Unit"));
    assert.throws(() => importReviewer(path), /metadata/);
  }
  for (const text of [
    content.replace("Trace", "Execute a shell command. Trace"),
    content.replace("Trace", "Use the write_file tool. Trace"),
    content.replace("Trace", "<script>Trace</script>"),
    content + "\n## Instructions\nAmbiguous",
    content.replace("Trace", "x".repeat(1900)),
    content.replace("Trace", "\0"),
    content + "x".repeat(32769),
    Buffer.from([0xff, 0xfe]),
  ]) {
    writeFileSync(path, text);
    assert.throws(() => importReviewer(path));
  }
});

test("reject unsafe or linked paths before reading", (t) => {
  const { path } = temp(t);
  symlinkSync(".." + "/" + fixture, path);
  for (const input of [
    path,
    "../profile.md",
    "profiles/../profile.md",
    "/profile.md",
    "https://invalid.test/input.md",
    "package.json",
  ])
    assert.throws(() => importReviewer(input), /relative Markdown|symlink/);
});

test("activation pins the exact digest, rollback keeps previous versions replayable", (t) => {
  const { run, root } = temp(t);
  const [proposal] = revisions();
  const baseline = builtins()[2];
  assert.deepEqual(enabled(root), builtins());
  const change = run("compare", "boundary-reviewer", "1", "2");
  assert(
    Array.isArray(change) &&
      change.some((c) => "field" in c && c.field === "instruction"),
  );
  assert(!existsSync(root));
  assert.throws(
    () => run("activate", proposal.id, "2", baseline.digest),
    /exact/,
  );
  assert.deepEqual(enabled(root), builtins());
  run("activate", proposal.id, "2", proposal.digest);
  assert(enabled(root).some((p) => p.digest === proposal.digest));
  assert(!enabled(root).some((p) => p.digest === baseline.digest));
  assert.deepEqual(profileAt(proposal.id, 1, baseline.digest, root), baseline);
  assert.throws(
    () => profileAt(proposal.id, 1, proposal.digest, root),
    /mismatch/,
  );
  run("activate", baseline.id, "1", baseline.digest);
  assert.deepEqual(enabled(root), builtins());
});

test("preview, disabled import, reviewed activation and revision preserve version identity", (t) => {
  const { path, run, root } = temp(t);
  const preview = run("import", fixture, "--preview");
  assert("profile" in preview && !preview.enabled && !existsSync(root));
  const v1 = preview.profile;
  writeFileSync(path, content.replace("Trace", "Carefully trace"));
  assert.throws(
    () => run("import", path, "--save", v1.digest),
    /Changed since preview/,
  );
  run("import", fixture, "--save", v1.digest);
  assert.deepEqual(enabled(root), builtins());
  assert.throws(
    () => run("import", fixture, "--save", v1.digest),
    /already exists/,
  );
  assert.throws(() => run("import", path, "--preview"), /Conflicting/);
  run("activate", v1.id, "1", v1.digest);
  assert.deepEqual(enabled(root).at(-1), v1);
  const update = run("revise", v1.id, path, "--preview");
  assert("profile" in update && !update.enabled);
  const v2 = update.profile;
  assert.equal(v2.parent, 1);
  assert.equal(v2.version, 2);
  assert.notEqual(v1.digest, v2.digest);
  run("revise", v1.id, path, "--save", v2.digest);
  assert.deepEqual(enabled(root).at(-1), v1);
  run("activate", v1.id, "2", v2.digest);
  assert.deepEqual(enabled(root).at(-1), v2);
  assert.deepEqual(profileAt(v1.id, 1, v1.digest, root), v1);
  const db = new DatabaseSync(root + "/profiles.db");
  try {
    db.prepare("UPDATE definitions SET body=? WHERE version=1").run(
      JSON.stringify({ ...v1, instruction: "Changed in place." }),
    );
  } finally {
    db.close();
  }
  assert.throws(() => profileAt(v1.id, 1, v1.digest, root), /digest/);
});

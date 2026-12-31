import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { Queue } from "../src/store.ts";
import { Workspace } from "../src/live/workspace.ts";
import {
  applyEdits,
  checkedDiff,
  cleanup,
  snapshot,
  temporary,
} from "../src/repo/snapshot.ts";
import { runtime, verify, scrub } from "../src/repo/python.ts";
import { scan, RepositoryLab } from "../src/repo/service.ts";
import { context } from "../src/repo/repair.ts";

const onlyMac = {
  skip:
    process.platform !== "darwin" ? "Requires the macOS Python sandbox" : false,
};
const source = "src/account.py";
const changes = [
  { file: source, before: "value > 10", after: "value >= 10" },
  {
    file: "src/price.py",
    before: "subtotal - applied",
    after: "max(0, subtotal - applied)",
  },
];
function fixture(t: TestContext) {
  const root = temporary();
  const cwd = join(root, "nested project");
  const folder = join(cwd, "src");
  mkdirSync(folder, { recursive: true });
  mkdirSync(join(cwd, "tests"));
  const write = (path: string, content: string) =>
    writeFileSync(join(cwd, path), content);
  write(source, "def qualifies(value):\n    return value > 10\n");
  write(
    "src/price.py",
    "def after_discount(subtotal, applied):\n    return subtotal - applied\n",
  );
  write(".env", "EXCLUDED=private");
  write("credentials.json", "{}");
  write(
    "tests/test_invoice.py",
    `import unittest
from price import after_discount
from account import qualifies

class Cases(unittest.TestCase):
    def test_threshold(self):
        self.assertTrue(qualifies(10))
    def test_credit(self):
        self.assertEqual(after_discount(5, 9), 0)
    def test_ordinary(self):
        self.assertEqual(after_discount(11, 2), 9)
        self.assertFalse(qualifies(9))
`,
  );
  symlinkSync("src/price.py", join(cwd, "link.py"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", HOME: root },
    });
  git("init", "-q");
  git("add", "--", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "Fixture",
  );
  write("untracked.py", "raise Exception('untracked')");
  const q = new Queue(join(root, "state"));
  const ws = new Workspace(q);
  const lab = new RepositoryLab(ws);
  t.after(async () => {
    await ws.active;
    q.db.close();
    cleanup(root);
  });
  return { root, cwd, git, write, q, ws, lab };
}
function input(path: string) {
  return {
    action: "repoStart" as const,
    path,
    key: scan(path).key,
    confirmed: true as const,
    runner: "unittest" as const,
    task: "Correct the eligibility threshold and cap the discount at zero",
    scope: [],
    mode: "manual" as const,
    edits: changes,
    extra: "",
    search: false,
  };
}
test("Git snapshot includes tracked edits, filters secrets and links, never edits tests or follows replacement paths", (t) => {
  const { cwd, write } = fixture(t);
  const initial = snapshot(cwd);
  assert.deepEqual(initial.sources, [source, "src/price.py"]);
  assert.deepEqual(
    [...initial.files.keys()],
    [source, "src/price.py", "tests/test_invoice.py"],
  );
  write(
    source,
    "def qualifies(value):\n    return value > 10\n# work in progress\n",
  );
  const next = snapshot(cwd);
  assert.equal(next.changed, 1);
  assert.notEqual(next.key, initial.key);
  for (const file of [
    "tests/test_invoice.py",
    "../account.py",
    "link.py",
    "untracked.py",
    "credentials.json",
    "/tmp/example.py",
  ]) {
    assert.throws(
      () => applyEdits(next, [], [{ ...changes[0], file }]),
      /selected/,
    );
  }
  assert.throws(() => applyEdits(next, [source], changes), /selected/);
  assert.throws(
    () => applyEdits(next, [], [{ ...changes[0], before: "value" }]),
    /exactly once/,
  );
  write(source, 'API_KEY = "unsafe-fixture-value"');
  assert.throws(() => snapshot(cwd), /credential/);
  rmSync(join(cwd, source));
  symlinkSync("price.py", join(cwd, source));
  assert.throws(() => snapshot(cwd), /regular files/);
});
test("multi-file diff is Git-root relative and checked without changing the working copy or index", (t) => {
  const { cwd, git } = fixture(t);
  const before = git("status", "--porcelain");
  const s = snapshot(cwd),
    a = applyEdits(s, [], changes);
  const diff = checkedDiff(s, a.files, a.paths);
  assert.match(diff, /a\/nested project\/src\/price.py/);
  assert.equal(diff.match(/^diff --git/gm)!.length, 2);
  assert.equal(snapshot(cwd).key, s.key);
  assert.equal(git("status", "--porcelain"), before);
});
test("model context stays restricted and bounded, long logs are scrubbed", (t) => {
  const { cwd } = fixture(t);
  const s = snapshot(cwd);
  const info = context(
    s,
    [source],
    "Threshold",
    {
      output: "password: example",
      failures: ["test_threshold"],
      count: 3,
      errors: 0,
      failed: 1,
      passed: false,
      identity: "",
      ms: 1,
      skipped: 0,
    },
    "",
  );
  assert.deepEqual(info.chosen, [source]);
  assert.doesNotMatch(
    info.request.prompt,
    /untracked|after_discount|EXCLUDED|password/,
  );
  assert.equal(
    scrub("a".repeat(500000) + "\nSECRET=x").split("\n")[1],
    "[redacted]",
  );
});
test(
  "sandbox denies access to original files, network, subprocesses and writes to the copy",
  onlyMac,
  async (t) => {
    const { cwd } = fixture(t);
    const py = runtime(cwd);
    const files = new Map([
      [
        "tests/test_isolation.py",
        Buffer.from(`import os, socket, subprocess, unittest
from pathlib import Path
class Checks(unittest.TestCase):
    def test_isolated(self):
        with self.assertRaises(PermissionError):
            Path(${JSON.stringify(join(cwd, source))}).read_text()
        with self.assertRaises(PermissionError):
            Path("new.py").write_text("changed")
        with self.assertRaises(PermissionError):
            subprocess.run(["/bin/echo", "denied"])
        with self.assertRaises(PermissionError):
            socket.create_connection(("127.0.0.1", 1))
        self.assertNotIn("PATH", os.environ)
`),
      ],
    ]);
    const r = await verify(files, py, "unittest", new AbortController().signal);
    assert.equal(r.passed, true, r.output);
    await assert.rejects(
      verify(
        new Map([["src/code.py", Buffer.from("")]]),
        py,
        "unittest",
        new AbortController().signal,
      ),
      /No runnable/,
    );
  },
);
test(
  "approval rechecks both versions, rejects a stale decision and leaves a create-only patch",
  onlyMac,
  async (t) => {
    const { cwd, git, lab, ws, q } = fixture(t);
    const original = snapshot(cwd);
    const { id } = lab.start(input(cwd));
    await ws.active;
    const r = lab.detail(id);
    assert.equal(r.status, "awaiting review", r.message);
    assert.equal(r.baseline!.failed, 2);
    assert.equal(r.attempts[0].report!.failed, 0);
    await assert.rejects(lab.decide(id, "0".repeat(64), true), /Stale/);
    const out = join(q.root, "exports", id + ".patch");
    assert.equal(existsSync(out), false);
    await lab.decide(id, r.review!, true);
    const patch = readFileSync(out, "utf8");
    assert.equal(patch, r.patch);
    git("apply", "--check", out);
    assert.equal(snapshot(cwd).key, original.key);
    await assert.rejects(lab.decide(id, r.review!, true), /Stale/);
  },
);
test(
  "new checkout edits invalidate a pending export, but rejection is still possible",
  onlyMac,
  async (t) => {
    const { cwd, lab, ws, write, q } = fixture(t);
    const data = input(cwd);
    const { id } = lab.start(data);
    await ws.active;
    const r = lab.detail(id);
    assert.equal(r.status, "awaiting review");
    write(source, "# a later edit\n");
    await assert.rejects(lab.decide(id, r.review!, true), /changed/);
    assert.throws(() => lab.start(data), /changed/);
    assert.equal((await lab.decide(id, r.review!, false)).status, "rejected");
    assert.equal(existsSync(join(q.root, "exports")), false);
  },
);
test(
  "rejects an apparent success with fewer tests, handles a clean baseline and cancels work",
  onlyMac,
  async (t) => {
    const { cwd, lab, ws } = fixture(t);
    const data = input(cwd);
    const real = lab.test;
    let n = 0;
    lab.test = async (...args) => {
      const report = await real(...args);
      return n++ ? { ...report, count: 1 } : report;
    };
    let r = lab.start(data);
    await ws.active;
    assert.equal(lab.detail(r.id).status, "blocked");
    assert.match(lab.detail(r.id).attempts[0].error!, /test list/);
    lab.test = async (...args) => ({
      ...(await real(...args)),
      passed: true,
      failed: 0,
    });
    r = lab.start(data);
    await ws.active;
    assert.equal(lab.detail(r.id).status, "clean");
    lab.test = real;
    r = lab.start(data);
    assert.throws(() => lab.start(data), /already/);
    lab.stop(r.id);
    await ws.active;
    assert.equal(lab.detail(r.id).status, "cancelled");
    assert.equal(lab.detail(r.id).review, undefined);
  },
);
test(
  "invalid model edit falls back to distinct rule-based attempts and collects a temporary regression test",
  onlyMac,
  async (t) => {
    const { cwd, lab, ws } = fixture(t);
    lab.generate = async () => {
      throw Error("offline");
    };
    const { edits, ...params } = input(cwd);
    const r = lab.start({
      ...params,
      mode: "repair",
      search: true,
      extra: `from unittest import TestCase
from account import qualifies
class More(TestCase):
    def test_larger(self):
        self.assertTrue(qualifies(20))`,
    });
    await ws.active;
    const result = lab.detail(r.id);
    assert.equal(result.status, "awaiting review", result.message);
    assert.equal(result.baseline!.count, 4);
    assert.equal(result.attempts.filter((a) => a.retained).length, 2);
    assert.match(result.attempts[0].error!, /model request/);
    assert.doesNotMatch(result.patch!, /test_patchtrial/);
    assert.ok(!existsSync(join(cwd, "tests", "test_patchtrial_extra.py")));
  },
);

test(
  "a repeated model proposal stops retries and cannot bypass the test boundary",
  onlyMac,
  async (t) => {
    const { cwd, ws } = fixture(t);
    const { edits, ...options } = input(cwd);
    const response = {
      edits: [{ file: source, before: "value > 10", after: "value > 11" }],
      problem: "",
      usage: {
        model: "fixture",
        modelDigest: "d".repeat(64),
        runtime: "test",
        quantization: "test",
        inputTokens: 1,
        outputTokens: 1,
        ms: 1,
        wallMs: 1,
        loadMs: 0,
        promptHash: "e".repeat(64),
      },
    };
    let calls = 0;
    const lab = new RepositoryLab(ws, async () => {
      calls++;
      return response;
    });
    const r = lab.start({ ...options, mode: "repair" });
    await ws.active;
    assert.equal(calls, 2);
    assert.equal(lab.detail(r.id).status, "blocked");
    assert.match(lab.detail(r.id).attempts[1].error!, /Repeated/);
    assert.equal(lab.detail(r.id).review, undefined);
  },
);

test("repository context prioritizes the traceback or called function over matching documentation", (t) => {
  const { cwd, write } = fixture(t);
  const text = [
    "# credit invoice credit charge discount account error count price",
    "# documentation only",
    ...Array.from({ length: 90 }, () => "# introduction"),
    "def invoice(amount):",
    "    return amount + 1",
    ...Array.from({ length: 70 }, () => "# unrelated code"),
    "def threshold(amount):",
    "    return amount > 20",
  ].join("\n");
  write(source, text);
  const s = snapshot(cwd);
  const sample = {
    output: "assert invoice(15) == 15",
    failures: ["test_invoice"],
    count: 1,
    failed: 1,
    skipped: 0,
    errors: 0,
    identity: "",
    ms: 1,
    passed: false,
  };
  const build = (output: string) =>
    context(
      s,
      [source],
      "Credit invoice charge discount account error count price",
      { ...sample, output },
      "",
    ).request.prompt;
  assert.match(build(sample.output), /return amount \+ 1/);
  assert.match(
    build('File "<sandbox>\/project\/src\/account.py", line 166'),
    /return amount > 20/,
  );
  assert.doesNotMatch(build(sample.output), /documentation only/);
});

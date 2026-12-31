// Recount this published collection directly from raw replies, measured costs
// and independent execution records. No production parser or scorer is used.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

type Check = { args: number[]; expected: number };
type Split = {
  count: number;
  passed: number;
  first?: Check & { actual: number };
};
type Candidate = {
  id: string;
  faulty: boolean;
  visible: Split;
  probes: Split;
  audit: Split;
  issue: {
    id: string;
    title: string;
    visible: Check[];
    probes: Check[];
    audit: Check[];
  };
};
type Reply = {
  verdict: "accept" | "reject" | "uncertain";
  witness: Check | null;
  reason: string;
};
type RecordRow = Reply & {
  raw: string;
  truncated: boolean;
  failure?: string;
  profileId: string;
  caseId: string;
  inputTokens: number;
  outputTokens: number;
  wallMs: number;
  loadMs: number;
  ms: number;
  witnessStatus: string;
};
const arms = ["general-reviewer", "agency-code-reviewer", "boundary-reviewer"];

function witness(c: Candidate, w: Check | null) {
  if (!w) return "none";
  assert.equal(w.args.length, c.issue.visible[0].args.length);
  assert(
    w.args.every(Number.isSafeInteger) && Number.isSafeInteger(w.expected),
  );
  for (const group of ["visible", "probes", "audit"] as const) {
    const known = c.issue[group].find(
      (row) => row.args.join(",") === w.args.join(","),
    );
    if (!known) continue;
    if (known.expected !== w.expected) return "wrong expectation";
    const verdict = c[group];
    if (verdict.passed === verdict.count) return "no discrepancy";
    // Every witness in this release that reached a failing split matched its
    // recorded first counterexample. Fail if the record cannot corroborate one.
    assert.deepEqual(verdict.first?.args, w.args);
    assert.equal(verdict.first.expected, w.expected);
    assert.notEqual(verdict.first.actual, w.expected);
    return "verified";
  }
  return "unverified";
}

test("recount paired reviewer results, witnesses and telemetry from all 72 raw responses", () => {
  const base = "evidence/reviewers-v1/";
  const b: {
    cases: Candidate[];
    rows: RecordRow[];
    summary: Record<string, unknown>;
    partial: boolean;
    retries: number;
  } = JSON.parse(readFileSync(base + "results.json", "utf8"));
  const report = readFileSync(base + "RESULTS.md", "utf8");
  const cells = report
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((s) => s.trim()),
    );
  function published(...values: (string | number)[]) {
    const expected = values.map(String);
    assert.equal(
      cells.filter((row) => JSON.stringify(row) === JSON.stringify(expected))
        .length,
      1,
      JSON.stringify(expected),
    );
  }
  assert.equal(b.partial, false);
  assert.equal(b.retries, 0);
  assert.equal(b.rows.length, 72);
  assert.equal(new Set(b.cases.map((c) => c.id)).size, 24);
  const tasks = new Set(b.cases.map((c) => c.issue.id));
  assert.equal(tasks.size, 12);
  for (const id of tasks)
    assert.deepEqual(
      b.cases
        .filter((c) => c.issue.id === id)
        .map((c) => c.faulty)
        .sort(),
      [false, true],
    );

  const pairs = b.cases.map((c) => {
    assert.equal(c.visible.passed, 3);
    const fault = c.probes.passed < c.issue.probes.length;
    assert.equal(c.faulty, fault);
    if (!fault) assert.equal(c.audit.passed, 48);
    const panel = arms.map((profile) => {
      const found = b.rows.filter(
        (r) => r.caseId === c.id && r.profileId === profile,
      );
      assert.equal(found.length, 1);
      const row = found[0];
      // The released trace contains complete valid responses for every arm.
      assert.equal(row.failure, undefined);
      assert.equal(row.truncated, false);
      const reply: Reply = JSON.parse(row.raw);
      assert.deepEqual(reply, {
        verdict: row.verdict,
        reason: row.reason,
        witness: row.witness,
      });
      assert(["accept", "reject", "uncertain"].includes(reply.verdict));
      assert(reply.reason.trim() && reply.reason.length <= 500);
      const status = witness(c, reply.witness);
      assert.equal(status, row.witnessStatus);
      return {
        row,
        task: c.issue.id,
        fault,
        yes: reply.verdict === "accept",
        no: reply.verdict === "reject",
        verified: status === "verified",
        exact: reply.verdict === (fault ? "reject" : "accept"),
      };
    });
    published(
      c.issue.title,
      fault ? "Fault" : "Control",
      ...panel.map((r) => r.row.verdict),
    );
    return panel;
  });
  for (const [i, profile] of arms.entries()) {
    const decisions = pairs.map((panel) => ({
      ...panel[i],
      baseline: panel[0].exact,
    }));
    // A defect caught on one task and an accepted control on another do
    // not show that the reviewer distinguished the two bodies of either task.
    const distinguished = [...tasks].filter((id) =>
      decisions.filter((r) => r.task === id).every((r) => r.exact),
    );
    assert.deepEqual(distinguished, [], profile);
    const count = (fn: (r: (typeof decisions)[number]) => boolean) =>
      decisions.filter(fn).length;
    const total = (
      key: "inputTokens" | "outputTokens" | "ms" | "loadMs" | "wallMs",
    ) => decisions.reduce((n, d) => n + d.row[key], 0);
    const s = {
      caught: count((r) => r.fault && r.no),
      falseApprovals: count((r) => r.fault && r.yes),
      falseAlarms: count((r) => !r.fault && r.no),
      accepted: count((r) => !r.fault && r.yes),
      rejections: count((r) => r.no),
      verified: count((r) => r.fault && r.verified),
      exact: count((r) => r.exact),
      uncertain: count((r) => !r.yes && !r.no),
      malformed: 0,
      errors: 0,
      completed: decisions.length,
      calls: decisions.length,
      wins: count((r) => r.exact && !r.baseline),
      ties: count((r) => r.exact === r.baseline),
      losses: count((r) => !r.exact && r.baseline),
      inputTokens: total("inputTokens"),
      outputTokens: total("outputTokens"),
      ms: total("ms"),
      loadMs: total("loadMs"),
      wallMs: total("wallMs"),
    };
    assert.equal(
      s.caught + s.falseApprovals + count((r) => r.fault && !r.yes && !r.no),
      12,
    );
    assert.equal(
      s.accepted + s.falseAlarms + count((r) => !r.fault && !r.yes && !r.no),
      12,
    );
    assert.equal(s.wins + s.ties + s.losses, 24);
    assert.deepEqual(s, b.summary[profile]);
    published(
      profile,
      s.caught,
      s.falseApprovals,
      s.falseAlarms,
      s.accepted,
      s.verified,
      s.exact,
      [s.wins, s.ties, s.losses].join(" / "),
    );
    published(
      profile,
      s.calls,
      s.completed,
      s.uncertain,
      s.malformed,
      s.errors,
      count((r) => r.no && r.verified) + "/" + s.rejections,
      s.inputTokens,
      s.outputTokens,
      s.wallMs,
      s.loadMs,
    );
  }
});

// Independent release check. Read only the public artifacts, without using the
// router, report generator, verifier, summary counters or any other src imports.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

type Counts = { count: number; passed: number; first?: unknown };
type Attempt = {
  stage: string;
  repairOf?: string;
  visible: Counts;
  probes: Counts;
  audit?: Counts;
  inputTokens: number;
  outputTokens: number;
};
type Row = {
  issue: {
    id: string;
    title: string;
    visible: unknown[];
    probes: unknown[];
    audit: unknown[];
  };
  attempts: Attempt[];
  decisions: Record<
    string,
    { calls: number; selected: string | null; outcome: string }
  >;
};
type Evidence = {
  rows: Row[];
  summary: unknown;
  actual: unknown;
  hash: string;
};
const scheduled =
  "parking backoff overtime rotation refund window seats credits batches overflow rollover tariff".split(
    " ",
  );
const names = {
  small: "0.5B patch",
  large: "1.5B rewrite",
  escalate: "Escalate",
  repair: "Escalate + one repair",
};

function totals() {
  return {
    tasks: 0,
    qualified: 0,
    solved: 0,
    auditFailures: 0,
    unqualified: 0,
    incomplete: 0,
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
  };
}
function requireCount(result: Counts, size: number) {
  assert.equal(result.count, size);
  assert(
    Number.isInteger(result.passed) &&
      result.passed >= 0 &&
      result.passed <= size,
  );
  assert.equal(result.first === undefined, result.passed === size);
}
function addCall(
  sum: { calls: number; inputTokens: number; outputTokens: number },
  a: Attempt,
) {
  assert(Number.isSafeInteger(a.inputTokens) && a.inputTokens > 0);
  assert(Number.isSafeInteger(a.outputTokens) && a.outputTokens > 0);
  sum.calls++;
  sum.inputTokens += a.inputTokens;
  sum.outputTokens += a.outputTokens;
}

function recount(jsonFile: string, markdownFile: string) {
  const bundle: Evidence = JSON.parse(readFileSync(jsonFile, "utf8"));
  const markdown = readFileSync(markdownFile, "utf8");
  const table = markdown
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((s) => s.trim()),
    );
  function verifyRow(expected: (string | number)[]) {
    assert.deepEqual(
      table.filter((cells) => cells[0] === expected[0]),
      [expected.map(String)],
    );
  }
  assert.deepEqual(
    bundle.rows.map((r) => r.issue.id),
    scheduled,
  );
  const actual = { calls: 0, inputTokens: 0, outputTokens: 0 };
  const stats: Record<string, ReturnType<typeof totals>> = {
    small: totals(),
    large: totals(),
    escalate: totals(),
    repair: totals(),
  };
  for (const { issue, attempts, decisions } of bundle.rows) {
    assert.equal(issue.visible.length, 3);
    assert.equal(issue.audit.length, 48);
    const required = 3 + issue.probes.length;
    const score = (a: Attempt) => a.visible.passed + a.probes.passed;
    for (const a of attempts) {
      addCall(actual, a);
      requireCount(a.visible, 3);
      requireCount(a.probes, issue.probes.length);
      // Every qualifying arm is selected by at least one of the four policies.
      if (score(a) === required) {
        assert(a.audit);
        requireCount(a.audit, 48);
      } else assert.equal(a.audit, undefined);
    }
    const [patch, rewrite, repair] = attempts;
    const needRepair = Math.max(score(patch), score(rewrite)) < required;
    assert.deepEqual(
      attempts.map((a) => a.stage),
      needRepair ? ["patch", "rewrite", "repair"] : ["patch", "rewrite"],
    );
    if (needRepair)
      assert.equal(
        repair.repairOf,
        score(rewrite) > score(patch) ? "rewrite" : "patch",
      );
    // Traverse each arm's allowed attempts and stop at the first qualifying
    // body, even if the independent audit subsequently rejects it.
    const cells = [issue.title];
    for (const [policy, indices] of Object.entries({
      small: [0],
      large: [1],
      escalate: [0, 1],
      repair: [0, 1, 2],
    })) {
      const t = stats[policy];
      t.tasks++;
      let chosen: Attempt | undefined;
      let calls = 0;
      for (const i of indices) {
        const a = attempts[i];
        addCall(t, a);
        calls++;
        if (score(a) === required) {
          chosen = a;
          break;
        }
      }
      const solved = chosen?.audit?.passed === 48;
      if (chosen) {
        t.qualified++;
        if (solved) t.solved++;
        else t.auditFailures++;
      } else t.unqualified++;
      const d = decisions[policy];
      assert.equal(d.calls, calls);
      assert.equal(d.selected, chosen?.stage ?? null);
      assert.equal(
        d.outcome,
        !chosen ? "blocked" : solved ? "review" : "audit-failed",
      );
      cells.push(
        !chosen ? "—" : chosen.stage + (solved ? "" : " (audit failed)"),
      );
    }
    verifyRow([...cells, attempts.length]);
  }
  const examplePasses = bundle.rows
    .flatMap((r) => r.attempts)
    .filter((a) => a.visible.passed === a.visible.count);
  assert.equal(examplePasses.length, 20);
  assert(examplePasses.every((a) => a.probes.passed < a.probes.count));
  assert.deepEqual(bundle.actual, actual);
  assert.deepEqual(bundle.summary, stats);
  assert(
    markdown.includes(
      "**" +
        actual.calls +
        " real calls**, " +
        actual.inputTokens +
        " input tokens and " +
        actual.outputTokens +
        " output tokens",
    ),
  );
  assert(markdown.includes(bundle.hash));
  for (const [policy, label] of Object.entries(names)) {
    const s = stats[policy];
    const ratio = s.qualified
      ? s.auditFailures + "/" + s.qualified
      : "no selections";
    verifyRow([
      label,
      s.solved + "/" + s.tasks,
      s.qualified,
      ratio,
      s.unqualified,
      s.incomplete,
      s.calls,
      s.inputTokens,
      s.outputTokens,
    ]);
  }
}
test("published benchmark decisions, costs and Markdown reconcile to raw attempt counts", () => {
  recount("evidence/benchmark.json", "evidence/RESULTS.md");
});

import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest, suite } from "../src/contracts.ts";
import { boundedJSON, defaults } from "../src/models.ts";
import { Queue, leaseMs } from "../src/store.ts";
import { dataTag } from "../src/explorer.ts";
import { retrieve, seedNote } from "../src/agentos/context.ts";
import { plan } from "../src/agentos/planner.ts";
import { builtins } from "../src/agentos/registry.ts";
import { blind, parse, score, witnessStatus } from "../src/agentos/review.ts";
import { Ledger } from "../src/agentos/ledger.ts";
import {
  metrics,
  compile,
  rawOnly,
  type Comparison,
} from "../src/agentos/replay.ts";
import { runComparison, type Prepared } from "../src/agentos/experiment.ts";
import {
  teamSpec,
  executeTeam,
  verifyTeam,
  teamDecision,
  teamDemo,
  courier,
  type TeamRun,
} from "../src/agentos/workflow.ts";
const file: Comparison = JSON.parse(
  readFileSync("evidence/reviewers-v1/results.json", "utf8"),
);
const { runtime, ...manifest } = file.manifest;
const prepared: Prepared = { cases: file.cases, manifest };
function queue(t: TestContext, clock = Date.now) {
  const path = mkdtempSync(join(tmpdir(), "agentos-"));
  const q = new Queue(path, clock);
  t.after(() => {
    q.db.close();
    rmSync(path, { recursive: true, force: true });
  });
  return q;
}

test("blind payload is identical across arms outside the profile, contains no reference or adjudication fields", () => {
  const [a, b, c] = builtins();
  for (const item of file.cases) {
    const issue = {
      ...item.issue,
      title: "LEAK",
      id: "LEAK",
      original: "LEAK",
      probes: [{ args: [777777], expected: 999999 }],
      audit: [{ args: [999990], expected: 777777 }],
    };
    const requests = [a, b, c].map((p) => blind(issue, item.body, p));
    assert.equal(new Set(requests.map((x) => x.prompt)).size, 1);
    for (const x of requests) {
      assert.doesNotMatch(
        JSON.stringify(x),
        /LEAK|777777|999999|999990|profileDigest|caseId|faulty/,
      );
      assert(x.prompt.includes(item.body));
      assert(x.prompt.includes(issue.requirement));
    }
  }
  assert.throws(() => blind(courier, "a".repeat(4096), a), /context/);
});
test("witness validity, missing witness, malformed and truncated replies are distinct", async () => {
  const x = { verdict: "reject", reason: "Look here" };
  assert.equal(parse(JSON.stringify(x), false, 1).verdict, "reject");
  assert.equal(
    parse(JSON.stringify({ ...x, witness: null }), false, 1).verdict,
    "reject",
  );
  assert.equal(parse("{", true, 1).error, "truncated");
  assert.equal(parse("{", false, 1).error, "invalid JSON");
  assert.equal(
    parse(JSON.stringify({ ...x, tool: "run", witness: null }), false, 1).error,
    "invalid fields",
  );
  for (const args of [["1"], [], [1.1], [1, 2]]) {
    assert.equal(
      parse(JSON.stringify({ ...x, witness: { args, expected: 0 } }), false, 1)
        .error,
      "invalid witness",
    );
  }
  const s = suite[0],
    w = s.probes[0];
  assert.equal(await witnessStatus(w, s, s.original), "verified");
  assert.equal(
    await witnessStatus({ ...w, expected: 42 }, s, s.original),
    "wrong expectation",
  );
  assert.equal(
    await witnessStatus(s.audit[0], s, s.original, true),
    "unverified",
  );
  assert.equal(await witnessStatus(w, s, "return '0';"), "unverified");
  for (const failure of ["missing model", "timeout"]) {
    const result = await score(
      { ...rawOnly(file.rows[0]), failure },
      s,
      s.original,
    );
    assert.equal(result.verdict, "error");
    assert.equal(result.reason, failure);
  }
  await assert.rejects(
    boundedJSON(new Response("a".repeat(1024 * 1024 + 1))),
    /Oversized/,
  );
});
test("always accept, always reject and abstain show the correct class denominators", () => {
  const id = "general-reviewer";
  for (const verdict of [
    "accept",
    "reject",
    "uncertain",
    "invalid",
    "error",
  ] as const) {
    const rows = file.rows
      .filter((r) => r.profileId === id)
      .map((r) => ({ ...r, verdict, witnessStatus: "none" }));
    const m = metrics(rows, file.cases, id);
    assert.equal(m.caught, verdict === "reject" ? 12 : 0);
    assert.equal(m.falseAlarms, m.caught);
    assert.equal(m.falseApprovals, verdict === "accept" ? 12 : 0);
    assert.equal(m.accepted, m.falseApprovals);
    assert.equal(m.exact, m.accepted + m.caught);
    assert.equal(m.ties, 24);
    assert.equal(m.completed + m.errors, 24);
    assert.equal(
      m.accepted +
        m.falseAlarms +
        m.falseApprovals +
        m.caught +
        m.errors +
        m.malformed +
        m.uncertain,
      24,
    );
  }
  for (const p of manifest.profiles) {
    const pairs = suite.map((s) =>
      file.cases.filter((c) => c.issue.id === s.id),
    );
    assert.equal(
      pairs.filter((pair) =>
        pair.every(
          (c) =>
            file.rows.find((r) => r.profileId === p.id && r.caseId === c.id)
              ?.verdict === (c.faulty ? "reject" : "accept"),
        ),
      ).length,
      0,
    );
  }
});
test("mismatched prompt, model, duplicate, missing and switched rows fail even if resealed", async () => {
  for (const field of [
    "promptHash",
    "caseId",
    "modelDigest",
    "profileDigest",
    "duplicate",
    "missing",
  ] as const) {
    const responses = file.rows.map(rawOnly);
    if (field === "duplicate") responses[1] = responses[0];
    else if (field === "missing") responses.pop();
    else responses[0][field] = "0".repeat(64);
    await assert.rejects(
      compile(prepared, {
        responses,
        retries: 0,
        seal: digest({ id: manifest.id, responses, retries: 0 }),
      }),
      /mismatch/,
    );
  }
  const responses = file.rows.map(rawOnly);
  responses[0].raw = "{}";
  await assert.rejects(
    compile(prepared, { responses, retries: 0, seal: file.seal }),
    /seal/,
  );
});
test("expired holder cannot reacquire its own object, append, or release a replacement", (t) => {
  let now = 100;
  const q = queue(t, () => now),
    first = new Ledger(q, "case", {}),
    second = new Ledger(q, "case", {});
  first.claim();
  assert.throws(() => second.claim(), /leased/);
  now += leaseMs;
  assert.throws(() => first.claim(), /fresh/);
  second.claim();
  assert.throws(() => first.append("bad", "", {}), /Lost/);
  assert.throws(() => first.renew(true), /Lost/);
  second.append("good", "", {});
  assert.equal(second.history().length, 1);
  assert.throws(() => q.db.exec("DELETE FROM steps"), /append only/);
});
test("resume after an interrupted dispatch reuses terminal predictions and budgets one retry", async (t) => {
  const q = queue(t);
  const reduced = {
    ...prepared,
    manifest: { ...manifest, order: manifest.order.slice(0, 3), calls: 3 },
  };
  const journal = new Ledger(q, manifest.id, reduced.manifest);
  journal.claim();
  for (const row of file.rows.slice(0, 2)) {
    const key = row.caseId + "-" + row.profileDigest;
    journal.append("reserve", key, 1);
    if (row === file.rows[0]) journal.append("answer", key, rawOnly(row));
  }
  journal.renew(true);
  let calls = 0;
  const record = await runComparison(q, reduced, async () =>
    rawOnly(file.rows[++calls]),
  );
  assert.equal(calls, 2);
  assert.equal(record.retries, 1);
  assert.deepEqual(await runComparison(q, reduced), record);
  assert.equal(journal.history().filter((r) => r.kind === "sealed").length, 1);
});
test("memory is scoped by project, capability, evidence and review, with no promotion from a run", async () => {
  const seed = await seedNote();
  for (const change of [
    { project: "foreign" },
    { family: "other" },
    { status: "proposed" as const },
    { status: "rejected" as const },
    { text: "hidden answer" },
    { evidenceDigest: "edited" },
  ])
    assert.deepEqual(
      retrieve([{ ...seed, ...change }], [seed], "demo", ["boundary"]),
      [],
    );
  assert.deepEqual(retrieve([seed], [seed], seed.sourceRun, ["boundary"]), []);
  assert.deepEqual(retrieve([seed], [seed], "demo", ["review"]), []);
  const active = builtins();
  assert.equal(plan("General issue", active).reviewer.id, "general-reviewer");
  assert.throws(() => plan("test", active, "disabled"), /disabled/);
  assert.throws(() => plan("test", active, undefined, 1), /Budget/);
  assert.match(
    plan(
      "wrap",
      active.filter((p) => p.id !== "boundary-reviewer"),
    ).reason,
    /Falling back/,
  );
});
test("optimistic review cannot override failed probes or change team identity", async () => {
  const run: TeamRun = JSON.parse(readFileSync("evidence/team.json", "utf8"))
    .runs[0];
  const spec = await teamSpec(builtins(), false, run.id);
  assert.equal(run.review.verdict, "accept");
  assert.equal((await verifyTeam(spec, run)).decision.outcome, "blocked");
  await assert.rejects(
    verifyTeam(spec, {
      ...run,
      review: { ...run.review, modelDigest: "0".repeat(64) },
    }),
    /Model changed/,
  );
});
test("reviewed local workflow reruns candidate bytes before a create-only export", async (t) => {
  const q = queue(t);
  const id = "10000000-0000-4000-a000-000000000001";
  const spec = await teamSpec(builtins(), true, id, undefined, q);
  const modelDigest = "a".repeat(64);
  const run = await executeTeam(
    spec,
    {
      generate: async (req) => {
        assert.equal(
          req.prompt.includes(spec.notes[0].text),
          req.stage === "patch",
        );
        assert(!req.prompt.includes("5005"));
        if (req.stage === "repair")
          assert.equal(req.prompt.match(/Failed check/g)?.length, 1);
        return {
          body:
            req.stage === "patch"
              ? courier.original
              : "return 300 + Math.ceil(grams/500)*75;",
          model: defaults[req.stage],
          modelDigest,
          inputTokens: 10,
          outputTokens: 10,
          ms: 10,
          loadMs: 1,
          quantization: "test",
          runtime: "1.0.0",
          promptHash: digest(req),
        };
      },
      review: async (s, body, p) => ({
        ...rawOnly(file.rows[0]),
        modelDigest,
        profileId: p.id,
        profileDigest: p.digest,
        caseId: id,
        promptHash: digest(blind(s, body, p)),
        raw: JSON.stringify({
          verdict: "reject",
          reason: "Check",
          witness: null,
        }),
      }),
      seal: (locked) => assert.equal(locked.selected, "repair"),
    },
    AbortSignal.timeout(10000),
  );
  assert(run.approval);
  const log = new Ledger(q, id, spec);
  log.claim();
  log.append("decision", "review", run);
  log.renew(true);
  await assert.rejects(teamDecision(q, id, "stale", true), /Stale/);
  const path = await teamDecision(q, id, run.approval, true);
  assert.match(readFileSync(path, "utf8"), /Math.ceil/);
  await assert.rejects(teamDecision(q, id, run.approval, true), /Stale/);
  q.db
    .prepare("UPDATE experiments SET manifest=? WHERE id=?")
    .run(JSON.stringify({ ...spec, notes: [] }), id);
  await assert.rejects(teamDemo(q, true, undefined, id), /Changed team/);
});
test("static JSON cannot close its script element", () => {
  assert(
    !dataTag("data", "</script><script>bad()</script>").includes("<script>bad"),
  );
});

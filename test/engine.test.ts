// Offline fixtures only. Synthetic responses never enter the published experiment.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { decideReview, publishFile } from "../src/approval.ts";
import { digest, source, suite, type Issue } from "../src/contracts.ts";
import { collect, replay, type Bundle } from "../src/evidence.ts";
import {
  decode,
  defaults,
  generate,
  options,
  request,
  responseOnly,
  type Provider,
  type Request,
  type ResponseLog,
} from "../src/models.ts";
import { decide, reconstruct } from "../src/policy.ts";
import { Queue, leaseMs, type Run } from "../src/store.ts";
import { work } from "../src/worker.ts";

const fixture: Issue = {
  id: "increment",
  title: "Increment",
  requirement: "Add one to n.",
  params: ["n"],
  original: "return n; // original only",
  visible: [{ args: [10], expected: 11 }],
  probes: [
    { args: [5011], expected: 5012 },
    { args: [6022], expected: 6023 },
  ],
  audit: [{ args: [94019], expected: 94020 }],
};
const correct = "const result = n + 1;\nreturn result;";
const onePass = "return n === 10 ? 11 : 0;";

function temporary(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "patchtrial-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function environment(t: TestContext) {
  const handles: Queue[] = [];
  t.after(() => {
    for (const q of handles) if (q.db.isOpen) q.db.close();
  });
  const root = temporary(t);
  let time = 1_000_000;
  const open = () => {
    const q = new Queue(root, () => time);
    handles.push(q);
    return q;
  };
  return {
    queue: open(),
    open,
    advance(ms: number) {
      time += ms;
    },
  };
}

function reply(req: Request, body: string): ResponseLog {
  return {
    model: defaults[req.stage],
    modelDigest: digest(defaults[req.stage]),
    runtime: "0.0.1",
    quantization: "fixture",
    body,
    promptHash: digest(req),
    inputTokens: 4,
    outputTokens: 7,
    ms: 10,
    loadMs: 1,
  };
}

function scripted(...bodies: string[]) {
  const calls: Request[] = [];
  const provider: Provider = async (req) => {
    calls.push(req);
    if (!bodies.length) throw Error("Unexpected fixture call");
    return reply(req, bodies.shift()!);
  };
  return { calls, provider };
}

async function trial(q: Queue, ...bodies: string[]) {
  const { calls, provider } = scripted(...bodies);
  const id = q.submit(fixture);
  const run = await work(q, q.claim()!, provider);
  assert.equal(run.id, id);
  return { calls, run };
}

test("a live lease excludes other workers and a lost fence cannot write a late completion", async (t) => {
  const { queue: q, open, advance } = environment(t);
  const other = open();
  const id = q.submit(fixture);
  const original = q.claim()!;
  advance(leaseMs - 1);
  q.renew(original);
  advance(1);
  assert.equal(other.claim(), null);
  const start = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const stale = work(q, original, async (req) => {
    start.resolve();
    await release.promise;
    return reply(req, "return -1;");
  });
  await start.promise;
  assert.equal(other.get(id).reserved, 1, "reserve before dispatch");
  advance(leaseMs);
  const owner = other.claim()!;
  assert.equal(owner.fence, original.fence + 1);
  assert.throws(() => q.reserve(original, "rewrite"), /Lost lease/);
  assert.throws(() => q.renew(original), /Lost lease/);
  release.resolve();
  await assert.rejects(stale, /Lost lease/);
  const result = await work(other, owner, scripted(correct).provider);
  assert.equal(result.status, "awaiting review");
  assert.equal(result.reserved, 2);
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].body, correct);
  assert.throws(
    () =>
      q.update(original, "late", (r) => {
        r.status = "exported";
      }),
    /Lost lease/,
  );
  assert.deepEqual(q.get(id), result);
  assert.equal(q.claim(), null);
  assert.deepEqual(
    q.events(id).map((e) => e.kind),
    [
      "queued",
      "claimed",
      "reserved",
      "recovered",
      "reserved",
      "generated",
      "tested",
      "sealed",
      "audited",
      "decided",
    ],
  );
  for (const sql of ["DELETE FROM events", "UPDATE events SET kind='edited'"])
    assert.throws(() => q.db.exec(sql), /append only/);
});

test("reopening SQLite resumes a durable response before verification with no repeat call", async (t) => {
  const { queue: q, open, advance } = environment(t);
  const id = q.submit(fixture);
  const lease = q.claim()!;
  q.reserve(lease, "patch");
  q.update(
    lease,
    "generated",
    (r) => {
      r.pending = reply(request(fixture, "patch"), onePass);
    },
    "patch",
  );
  q.db.close();
  advance(leaseMs);
  const recovered = open();
  const { provider, calls } = scripted(correct);
  const run = await work(recovered, recovered.claim()!, provider);
  assert.equal(run.id, id);
  assert.equal(run.status, "awaiting review");
  assert.equal(run.decision?.selected, "rewrite");
  assert.equal(run.reserved, 2);
  assert.equal(run.pending, undefined);
  assert.deepEqual(
    calls.map((r) => r.stage),
    ["rewrite"],
  );
  assert.deepEqual(
    run.attempts.map((a) => a.stage),
    ["patch", "rewrite"],
  );
});

test("a child exiting during rewrite leaves the tested patch and both reservations durable", async (t) => {
  const { queue: q, open, advance } = environment(t);
  const id = q.submit(fixture);
  q.db.close();
  const workerPath = fileURLToPath(
    new URL("./fixtures/interrupted-worker.ts", import.meta.url),
  );
  const child = spawnSync(
    process.execPath,
    [workerPath, q.root, String(q.now())],
    {
      env: {},
      encoding: "utf8",
      timeout: 15000,
    },
  );
  assert.equal(child.status, 23, child.stderr);
  const replacement = open();
  const interrupted = replacement.get(id);
  assert.equal(interrupted.status, "running");
  assert.equal(interrupted.reserved, 2);
  assert.deepEqual(
    interrupted.attempts.map((a) => a.stage),
    ["patch"],
  );
  assert.equal(replacement.claim(), null);
  advance(leaseMs);
  const { provider, calls } = scripted(correct);
  const completed = await work(replacement, replacement.claim()!, provider);
  assert.deepEqual(
    calls.map((c) => c.stage),
    ["rewrite"],
  );
  assert.equal(completed.reserved, 3);
  assert.equal(completed.status, "awaiting review");
  assert.deepEqual(completed.attempts[0], interrupted.attempts[0]);
});

test("repeated interruptions consume reserved calls and cannot reset the deadline", async (t) => {
  const { queue: q, advance } = environment(t);
  const id = q.submit(fixture);
  const lease = q.claim()!;
  const deadline = q.get(id).deadline;
  for (let i = 0; i < 3; i++) {
    q.reserve(i === 0 ? lease : q.claim()!, "patch");
    advance(leaseMs);
  }
  const { calls, provider } = scripted(correct);
  const failed = await work(q, q.claim()!, provider);
  assert.equal(failed.status, "failed");
  assert.match(failed.reason, /budget exhausted/);
  assert.equal(failed.deadline, deadline);
  assert.equal(failed.reserved, 3);
  const late = q.submit(fixture);
  q.claim();
  advance(300_001);
  const expired = await work(q, q.claim()!, provider);
  assert.equal(expired.id, late);
  assert.equal(expired.status, "failed");
  assert.match(expired.reason, /deadline exceeded/i);
  assert.equal(calls.length, 0);
});

test("the batch spending limit holds independently of the three-call task cap", (t) => {
  const { queue: q } = environment(t);
  const batch = q.schedule();
  for (const _issue of suite) {
    const lease = q.claim(batch)!;
    for (const stage of ["patch", "rewrite", "repair"]) q.reserve(lease, stage);
  }
  assert.equal(
    q.list(batch).reduce((n, r) => n + r.reserved, 0),
    36,
  );
  // Simulate a scheduler erroneously attaching another task to a full batch.
  const extra = q.submit(fixture);
  q.db
    .prepare(
      "UPDATE runs SET batch=?, snapshot=json_set(snapshot,'$.batch',?) WHERE id=?",
    )
    .run(batch, batch, extra);
  const overBudget = q.claim(batch)!;
  assert.equal(overBudget.id, extra);
  assert.throws(
    () => q.reserve(overBudget, "patch"),
    /Benchmark budget exhausted/,
  );
  assert.equal(q.get(extra).reserved, 0);
  assert.deepEqual(
    q.events(extra).map((e) => e.kind),
    ["queued", "claimed"],
  );
  // An unrelated local request maintains its own budget.
  q.submit(fixture);
  assert.equal(q.reserve(q.claim()!, "patch").reserved, 1);
});

test("rewrite is independent and repair sees only the first ordered counterexample from the tie winner", async (t) => {
  const { queue } = environment(t);
  const rewrite = "return n === 10 ? 11 : -1;";
  const { run, calls } = await trial(queue, onePass, rewrite, correct);
  assert.equal(run.status, "awaiting review");
  assert.equal(run.decision?.selected, "repair");
  assert.equal(run.attempts[2].repairOf, "patch");
  assert.deepEqual(
    calls.map((c) => c.stage),
    ["patch", "rewrite", "repair"],
  );
  assert(calls[0].prompt.includes(fixture.original));
  assert(!calls[1].prompt.includes(fixture.original));
  assert(!calls[1].prompt.includes(onePass));
  for (const c of calls) {
    assert(c.prompt.includes("solve(10) = 11"));
    assert.doesNotMatch(JSON.stringify(c), /94019|94020|6022|6023/);
    if (c.stage !== "repair")
      assert.doesNotMatch(JSON.stringify(c), /5011|5012|Failed check/);
  }
  assert(calls[2].prompt.includes(onePass));
  assert(!calls[2].prompt.includes(rewrite));
  const feedback = calls[2].prompt.split("Failed check: ");
  assert.equal(feedback.length, 2);
  assert.deepEqual(JSON.parse(feedback[1].split("\n")[0]), {
    args: [5011],
    expected: 5012,
    actual: 0,
  });
});

test("a higher scoring rewrite gets one repair only and an unqualified run cannot export", async (t) => {
  const { queue: q } = environment(t);
  const { run, calls } = await trial(
    q,
    "return -1;",
    onePass,
    fixture.original,
  );
  assert.equal(calls.length, 3);
  assert.equal(run.attempts[2].repairOf, "rewrite");
  assert(calls[2].prompt.includes(onePass));
  assert(run.attempts.every((a) => !a.audit));
  assert.equal(run.status, "blocked");
  assert.equal(run.decision?.outcome, "blocked");
  await assert.rejects(decideReview(q, run.id, "none", true), /unavailable/);
  assert(!existsSync(join(q.root, "exports")));
});

test("the pre-audit seal stands even if the other benchmark arm passes its audit", async (t) => {
  const { queue: q } = environment(t);
  const batch = q.schedule();
  assert.equal(q.claim(), null);
  const parking = suite[0];
  const good =
    "return Math.min(1800,250*Math.ceil(Math.max(0,minutes-15)/30));";
  const overfit =
    "if(minutes===" + parking.audit[0].args[0] + ")return -1;" + good;
  const { provider, calls } = scripted(overfit, good);
  const r = await work(q, q.claim(batch)!, provider);
  assert.equal(calls.length, 2);
  assert(r.attempts.every((a) => a.clean));
  assert.equal(r.plans?.repair?.selected, "patch");
  assert.equal(r.plans?.large?.selected, "rewrite");
  assert.equal(r.decision?.outcome, "audit-failed");
  assert.equal(r.status, "blocked");
  assert.equal(r.review, undefined);
  assert.equal(r.attempts[0].audit?.passed, 47);
  assert.equal(decide(r.attempts, r.plans!.large!).outcome, "review");
  assert.equal(r.decision?.seal, r.plans?.repair?.seal);
  assert.equal(r.decision?.calls, 1);
  const events = q.events(r.id).map((e) => e.kind);
  assert.deepEqual(events.slice(-4), [
    "sealed",
    "audited",
    "audited",
    "decided",
  ]);
  await assert.rejects(
    decideReview(q, r.id, r.decision!.seal!, true),
    /unavailable/,
  );
  await assert.rejects(collect(q.list(batch)), /Partial collection/);
});

test("one qualified patch skips escalation and explicit approval exports only the checked bytes", async (t) => {
  const { queue: q } = environment(t);
  const { run, calls } = await trial(q, correct);
  assert.equal(calls.length, 1);
  assert.equal(run.status, "awaiting review");
  assert(run.review);
  assert(!existsSync(join(q.root, "exports")));
  for (const approve of [true, false])
    await assert.rejects(decideReview(q, run.id, "stale", approve), /Stale/);
  const path = await decideReview(q, run.id, run.review, true);
  assert.equal(path, join(q.root, "exports", run.id + ".patch"));
  assert.equal(q.get(run.id).status, "exported");
  assert.equal(q.events(run.id).at(-1)?.detail, run.review);
  const cwd = temporary(t);
  writeFileSync(join(cwd, "solve.js"), source(fixture, fixture.original));
  execFileSync("git", ["apply", "--check", path], { cwd });
  execFileSync("git", ["apply", path], { cwd });
  assert.equal(
    readFileSync(join(cwd, "solve.js"), "utf8"),
    source(fixture, correct),
  );
  await assert.rejects(decideReview(q, run.id, run.review, true), /Stale/);
});

test("a competing rejection during re-verification prevents a stale approval from writing", async (t) => {
  const { queue: q, open } = environment(t);
  const other = open();
  const { run: r } = await trial(q, correct);
  const approval = decideReview(q, r.id, r.review!, true);
  assert.equal(await decideReview(other, r.id, r.review!, false), "Rejected");
  await assert.rejects(approval, /Stale/);
  assert.equal(q.get(r.id).status, "rejected");
  assert(!existsSync(join(q.root, "exports")));
});

test("a previously valid digest does not approve changed bytes, labels or test counts", async (t) => {
  const { queue: q } = environment(t);
  const { run } = await trial(q, correct);
  const mutate: ((r: Run) => void)[] = [
    (r) => {
      r.attempts[0].body += "\n// changed";
    },
    (r) => {
      r.issue.audit[0].expected++;
    },
    (r) => {
      r.attempts[0].audit!.passed = 0;
    },
  ];
  for (const change of mutate) {
    const altered = structuredClone(run);
    change(altered);
    q.db
      .prepare("UPDATE runs SET snapshot=? WHERE id=?")
      .run(JSON.stringify(altered), run.id);
    await assert.rejects(
      decideReview(q, run.id, run.review!, true),
      /Stale or changed evidence/,
    );
    assert.equal(q.get(run.id).status, "awaiting review");
  }
  assert(!existsSync(join(q.root, "exports")));
});

test("exports recover identical bytes only and cannot follow a substituted directory", (t) => {
  const root = temporary(t);
  const id = "a".repeat(32);
  const path = publishFile(root, id, "checked");
  assert.equal(publishFile(root, id, "checked"), path);
  assert.throws(() => publishFile(root, id, "different"), /overwrite/);
  assert.throws(() => publishFile(root, "../" + id, "bad"), /Unsafe/);
  assert.equal(readFileSync(path, "utf8"), "checked");
  const linked = temporary(t);
  symlinkSync(root, join(linked, "exports"), "dir");
  assert.throws(() => publishFile(linked, id, "bad"), /local directory/);
  assert(!existsSync(join(root, id + ".patch")));
});

test("provider responses must have the right identity, prompt hash, token usage and complete body", () => {
  const req = request(fixture, "patch");
  const base = reply(req, correct);
  for (const override of [
    { model: defaults.rewrite },
    { modelDigest: "unknown" },
    { promptHash: "incorrect" },
    { runtime: "unknown" },
    { outputTokens: options.num_predict + 1 },
    { inputTokens: 0 },
    { loadMs: -1 },
    { body: "" },
    { body: "x".repeat(3001) },
    {
      body: "",
      invalid: "Invalid body JSON",
      rejectedText: JSON.stringify({ body: correct }),
    },
  ])
    assert.throws(() => responseOnly({ ...base, ...override }, req));
  for (const raw of [
    "{",
    "null",
    "[]",
    '{"body":1}',
    '{"body":"  "}',
    '{"body":"return 1;","extra":true}',
    JSON.stringify({ body: "x".repeat(3001) }),
  ]) {
    assert.deepEqual(decode(raw, false), {
      body: "",
      invalid: "Invalid body JSON",
      rejectedText: raw,
    });
  }
});

// This server speaks the tiny subset of the local provider protocol used here.
// Binding an ephemeral loopback port keeps tests away from real model services.
test("an absent model or identity drift fails the run, malformed and truncated replies count as attempts", async (t) => {
  const { queue: q } = environment(t);
  const originalPort = process.env.PATCHTRIAL_PORT;
  const requests: {
    model: string;
    stream: boolean;
    options: typeof options;
    messages: { role: string; content: string }[];
  }[] = [];
  let mode: "missing" | "changed" | "invalid" = "missing";
  let changed = false;
  const server = createServer(async (incoming, res) => {
    const send = (data: unknown) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(data));
    };
    if (incoming.url === "/api/tags") {
      return send({
        models:
          mode === "missing"
            ? []
            : [defaults.patch, defaults.rewrite].map((name) => ({
                name,
                digest: digest(changed ? "changed" : name),
                details: { quantization_level: "fixture" },
              })),
      });
    }
    if (incoming.url === "/api/version") return send({ version: "0.0.1" });
    if (incoming.url !== "/api/chat") {
      res.statusCode = 404;
      res.end();
      return;
    }
    let input = "";
    for await (const chunk of incoming) input += chunk;
    const body = JSON.parse(input);
    requests.push(body);
    if (mode === "changed") changed = true;
    const truncated = requests.length === 2;
    send({
      model: body.model,
      done: true,
      done_reason: truncated ? "length" : "stop",
      message: {
        role: "assistant",
        content: truncated ? JSON.stringify({ body: correct }) : '{"body":',
      },
      prompt_eval_count: 42,
      eval_count: truncated ? options.num_predict : 4,
      total_duration: 12000000,
      load_duration: 1000000,
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    if (originalPort === undefined) delete process.env.PATCHTRIAL_PORT;
    else process.env.PATCHTRIAL_PORT = originalPort;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  process.env.PATCHTRIAL_PORT = String(address.port);
  async function dispatch() {
    q.submit(fixture);
    return work(q, q.claim()!, generate);
  }
  const absent = await dispatch();
  assert.equal(absent.status, "failed");
  assert.match(absent.reason, /Missing model/);
  assert.equal(absent.attempts.length, 0);
  assert.equal(requests.length, 0);
  mode = "changed";
  const drift = await dispatch();
  assert.equal(drift.status, "failed");
  assert.match(drift.reason, /Model changed/);
  assert.equal(drift.attempts.length, 0);
  changed = false;
  requests.length = 0;
  mode = "invalid";
  const invalid = await dispatch();
  assert.equal(invalid.status, "blocked");
  assert.equal(invalid.reserved, 3);
  assert.deepEqual(
    invalid.attempts.map((a) => a.invalid),
    ["Invalid body JSON", "Token limit reached", "Invalid body JSON"],
  );
  assert(invalid.attempts.every((a) => a.body === "" && !a.clean && !a.audit));
  assert.equal(
    invalid.attempts[1].rejectedText,
    JSON.stringify({ body: correct }),
  );
  assert.deepEqual(
    requests.map((x) => x.model),
    [defaults.patch, defaults.rewrite, defaults.repair],
  );
  for (const wire of requests) {
    assert.equal(wire.stream, false);
    assert.deepEqual(wire.options, options);
    assert.deepEqual(
      wire.messages.map((m) => m.role),
      ["system", "user"],
    );
    assert.doesNotMatch(JSON.stringify(wire), /5011|6022|94019|94020/);
  }
});

test("reconstruction requires exactly the permitted stages and recalculates the verdict", async (t) => {
  const { queue: q } = environment(t);
  const { run } = await trial(q, correct);
  const first = run.attempts[0];
  await assert.rejects(reconstruct(fixture, [], false), /Missing generation/);
  await assert.rejects(
    reconstruct(fixture, [first], true),
    /Missing generation/,
  );
  await assert.rejects(
    reconstruct(fixture, [first, first], false),
    /generation order/,
  );
  const data = structuredClone(run.attempts);
  data[0].clean = false;
  data[0].audit!.passed = 0;
  const rebuilt = await reconstruct(fixture, data, false);
  assert.deepEqual(rebuilt.attempts, run.attempts);
  assert.deepEqual(rebuilt.decision, run.decision);
});

test("offline replay rejects tampering before and after recomputing a file checksum", async (t) => {
  const file = join(temporary(t), "edited.json");
  const bundle: Bundle = JSON.parse(
    readFileSync("evidence/benchmark.json", "utf8"),
  );
  const { hash, ...payload } = bundle;
  assert.equal(hash, digest(payload));
  payload.rows[0].attempts[0].visible.passed++;
  writeFileSync(file, JSON.stringify(bundle));
  await assert.rejects(replay(file), /bundle checksum/);
  writeFileSync(file, JSON.stringify({ ...payload, hash: digest(payload) }));
  await assert.rejects(replay(file), /parking attempts/);
  payload.rows.reverse();
  writeFileSync(file, JSON.stringify({ ...payload, hash: digest(payload) }));
  await assert.rejects(replay(file), /suite or task order/);
});

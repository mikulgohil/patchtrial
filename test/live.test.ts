import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../src/contracts.ts";
import { blind, type review } from "../src/agentos/review.ts";
import { defaults, type Provider } from "../src/models.ts";
import { Queue, leaseMs } from "../src/store.ts";
import { examples, profiles, Workspace } from "../src/live/workspace.ts";
import { liveServer } from "../src/live/server.ts";

const [issue] = examples;
const metrics = {
  modelDigest: digest("fixture"),
  quantization: "test",
  runtime: "1.0.0",
  ms: 1,
  loadMs: 0,
  inputTokens: 50,
  outputTokens: 10,
};
const generate: Provider = async (req) => ({
  ...metrics,
  model: defaults[req.stage],
  body: "return Math.abs(n);",
  promptHash: digest(req),
});
const reviewer: typeof review = async (s, body, profile, caseId) => ({
  ...metrics,
  model: defaults.rewrite,
  wallMs: 1,
  caseId,
  profileDigest: profile.digest,
  profileId: profile.id,
  promptHash: digest(blind(s, body, profile)),
  truncated: false,
  raw: JSON.stringify({
    verdict: "reject",
    reason: "Negative numbers fail.",
    witness: { args: [-1], expected: 1 },
  }),
});
function local(t: TestContext, now = Date.now) {
  const root = mkdtempSync(join(tmpdir(), "patchtrial-live-"));
  const q = new Queue(root, now);
  const ws = new Workspace(q, { generate, review: reviewer });
  t.after(async () => {
    await ws.active;
    q.db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return ws;
}
async function client(t: TestContext, ws: Workspace) {
  const server = liveServer(ws);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const origin = "http://127.0.0.1:" + addr.port;
  const res = await fetch(origin);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const token = (await res.text()).match(
    /name="patchtrial-session"\s+content="([0-9a-f]{64})"/,
  )?.[1];
  assert.ok(token);
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(origin + "/api", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-PatchTrial-Session": token,
        Origin: origin,
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { post, origin, token };
}

test("only this loopback session can use the JSON API, recorded evidence has no API credential", async (t) => {
  const ws = local(t);
  const { post, origin, token } = await client(t, ws);
  const replay = await fetch(origin + "/recorded");
  assert.ok(!(await replay.text()).includes(token));
  assert.match(
    replay.headers.get("content-security-policy")!,
    /default-src 'none'/,
  );
  assert.equal((await fetch(origin + "/api")).status, 404);
  const invalidHost = await new Promise<number | undefined>(
    (resolve, reject) => {
      request(origin, { headers: { Host: "unrelated.invalid" } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
        .on("error", reject)
        .end();
    },
  );
  assert.equal(invalidHost, 403);
  for (const foreign of [
    "null",
    "http://localhost:4184",
    "https://example.org",
    origin + ".example.org",
  ])
    assert.equal(
      (await post({ action: "init" }, { Origin: foreign })).status,
      403,
    );
  assert.equal(
    (await post({ action: "init" }, { "X-PatchTrial-Session": "stale" }))
      .status,
    403,
  );
  assert.equal(
    (await post({ action: "init" }, { "Content-Type": "text/plain" })).status,
    415,
  );
  assert.equal((await post("a".repeat(256 * 1024 + 1))).status, 413);
  assert.equal((await post("{")).status, 400);
  assert.equal((await post({ action: "init", path: "example" })).status, 400);
  assert.equal((await post({ action: "run" })).status, 400);
  assert.equal(
    (
      await post({
        action: "start",
        mode: "repair",
        issue: { ...issue, params: ["eval"] },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await post({
        action: "validate",
        issue: { ...issue, audit: issue.visible },
      })
    ).status,
    400,
  );
  assert.deepEqual(await (await post({ action: "history" })).json(), []);
  const result = await (await post({ action: "check", issue })).json();
  assert.deepEqual(result.probes.first, {
    args: [-1],
    expected: 1,
    actual: -1,
  });
  assert.equal("audit" in result, false);
  assert.equal(ws.history().length, 0);
});

test("synthetic patch requires a current review and explicit export confirmation", async (t) => {
  const ws = local(t);
  const { post } = await client(t, ws);
  const start = await post({ action: "start", mode: "repair", issue });
  assert.equal(start.status, 202);
  const { id } = await start.json();
  await ws.active;
  const result = await (await post({ action: "detail", id })).json();
  assert.equal(result.status, "awaiting review");
  assert.equal(result.attempts[0].audit.passed, 3);
  const decision = {
    action: "decide",
    decision: "export",
    id,
    digest: result.review,
  };
  const path = join(ws.queue.root, "exports", id + ".patch");
  assert.equal((await post(decision)).status, 400);
  assert.equal(
    (await post({ ...decision, confirmed: true, digest: digest("stale") }))
      .status,
    409,
  );
  assert.equal(existsSync(path), false);
  const confirmed = { ...decision, confirmed: true };
  assert.equal((await (await post(confirmed)).json()).status, "exported");
  assert.match(readFileSync(path, "utf8"), /\+return Math.abs\(n\);/);
  assert.equal((await post(confirmed)).status, 409);
  assert.equal((await post({ action: "resume", id })).status, 409);
});

test("blind review masks responses until sealed, verifies claims and never authorizes export", async (t) => {
  const ws = local(t);
  const barrier = Promise.withResolvers<void>();
  ws.providers.review = async (...args) => {
    if (args[2].id === profiles[1].id) await barrier.promise;
    return reviewer(...args);
  };
  const { id } = ws.start(issue, "review");
  await new Promise((resolve) => setImmediate(resolve));
  const partial = ws.detail(id);
  barrier.resolve();
  assert.equal(partial.comparison!.received, 1);
  assert.ok(!JSON.stringify(partial).includes("Negative numbers fail"));
  assert.equal(partial.comparison!.rows, undefined);
  assert.throws(() => ws.start(issue, "repair"), /already running/);
  await ws.active;
  const r = ws.detail(id);
  assert.equal(r.status, "reviewed");
  assert.equal(r.reserved, 3);
  assert.deepEqual(
    r.comparison!.rows!.map((row) => row.witnessStatus),
    ["verified", "verified", "verified"],
  );
  assert.equal(r.comparison!.audit!.passed, 1);
  assert.deepEqual(
    r.events.slice(-2).map((e) => e.kind),
    ["sealed", "verified"],
  );
  await assert.rejects(
    ws.decide(id, r.comparison!.seal!, true),
    /cannot authorize/,
  );
  assert.throws(() => ws.resume(id), /already claimed/);
});

test("recovery targets the requested run and reuses completed predictions under the same budget", async (t) => {
  let now = 100;
  const ws = local(t, () => now);
  const queued = ws.queue.submit(issue);
  const id = ws.queue.submitReview(
    issue,
    profiles.map((p) => p.digest),
  );
  const lease = ws.queue.claim(null, id)!;
  ws.queue.reserve(lease, profiles[0].id);
  const raw = await reviewer(
    issue,
    issue.original,
    profiles[0],
    id,
    new AbortController().signal,
  );
  ws.queue.update(lease, "prediction", (r) =>
    r.comparison!.responses.push(raw),
  );
  assert.equal(ws.detail(id).canResume, false);
  now += leaseMs + 1;
  assert.equal(ws.detail(id).canResume, true);
  const called: string[] = [];
  ws.providers.review = async (...args) => {
    called.push(args[2].id);
    assert.equal(args[5], raw.modelDigest);
    return reviewer(...args);
  };
  ws.resume(id);
  await ws.active;
  assert.equal(ws.detail(id).status, "reviewed");
  assert.equal(ws.detail(id).reserved, 3);
  assert.deepEqual(
    called,
    profiles.slice(1).map((p) => p.id),
  );
  assert.equal(ws.detail(queued).status, "queued");
  assert.throws(() => ws.queue.renew(lease), /Lost lease/);
  const batch = ws.queue.schedule();
  assert.throws(
    () => ws.detail(ws.queue.list(batch)[0].id),
    /Not a workspace run/,
  );
  assert.equal(ws.history().length, 2);
});

test("mismatched reviewer, model outages and failed audits cannot produce an approval", async (t) => {
  const ws = local(t);
  ws.providers.review = async (...args) => ({
    ...(await reviewer(...args)),
    profileId: "other",
  });
  const a = ws.start(issue, "review");
  await ws.active;
  assert.match(ws.detail(a.id).reason, /identity mismatch/);
  assert.equal(ws.detail(a.id).comparison!.rows, undefined);
  ws.providers.generate = async () => {
    throw Error("fetch failed");
  };
  const b = ws.start(issue, "repair");
  await ws.active;
  assert.equal(ws.detail(b.id).status, "failed");
  assert.match(ws.detail(b.id).reason, /Ollama unavailable/);
  ws.providers.generate = async (...args) => ({
    ...(await generate(...args)),
    body: "return n < -10 ? n : Math.abs(n);",
  });
  const c = ws.start(issue, "repair");
  await ws.active;
  assert.equal(ws.detail(c.id).status, "blocked");
  assert.equal(ws.detail(c.id).review, undefined);
  await assert.rejects(ws.decide(c.id, digest("invalid"), true), /unavailable/);
});

test("paired reviews must have the same contract and reviewer environment and different source", async (t) => {
  const ws = local(t);
  const before = ws.start(issue, "review").id;
  await ws.active;
  const changed = ws.start(
    { ...issue, requirement: "Return n unchanged.", original: "return n+1;" },
    "review",
  ).id;
  await ws.active;
  assert.equal(ws.detail(changed).comparison!.other, undefined);
  const after = ws.start(
    { ...issue, original: "return Math.abs(n);" },
    "review",
  ).id;
  await ws.active;
  assert.equal(ws.detail(before).comparison!.other, after);
  assert.equal(ws.detail(after).comparison!.other, before);
  assert.equal(
    ws.detail(after).comparison!.group,
    ws.detail(before).comparison!.group,
  );
  assert.equal(ws.history()[0].passed, 1);
  assert.equal(ws.history().at(-1)!.passed, 0);
  ws.providers.review = async (...args) => ({
    ...(await reviewer(...args)),
    modelDigest: digest("different"),
  });
  const alternate = ws.start(issue, "review").id;
  await ws.active;
  assert.equal(ws.detail(alternate).comparison!.other, undefined);
});

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import { digest } from "../contracts.ts";
import { publishFile } from "../approval.ts";
import type { Workspace } from "../live/workspace.ts";
import {
  applyEdits,
  checkedDiff,
  snapshot,
  safeText,
  ProjectError,
  requireProject,
  type Edit,
  type Snapshot,
} from "./snapshot.ts";
import { runtime, verify, type TestReport } from "./python.ts";
import { context, propose, alternatives, editsSchema } from "./repair.ts";

const path = z.string().min(1).max(2500);
const key = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.uuid();
const start = z.strictObject({
  action: z.literal("repoStart"),
  path,
  key,
  confirmed: z.literal(true),
  runner: z.enum(["unittest", "pytest"]),
  task: z.string().trim().min(1).max(900),
  scope: z.array(path).max(6),
  extra: z.string().max(16000).default(""),
  mode: z.enum(["repair", "check", "manual", "search"]),
  edits: editsSchema.optional(),
  search: z.boolean().default(false),
});
export const repositoryActions = [
  z.strictObject({ action: z.literal("repoScan"), path: path.optional() }),
  z.strictObject({ action: z.literal("repoFile"), path, key, file: path }),
  z.strictObject({ action: z.literal("repoHistory") }),
  z.strictObject({ action: z.literal("repoDetail"), id }),
  z.strictObject({ action: z.literal("repoStop"), id }),
  z.strictObject({
    action: z.literal("repoDecide"),
    id,
    digest: key,
    decision: z.enum(["reject", "export"]),
    confirmed: z.literal(true),
  }),
  start,
] as const;
type Input = z.infer<typeof start>;
type Attempt = {
  method: string;
  context: string[];
  patch?: string;
  error?: string;
  report?: TestReport;
  usage?: Awaited<ReturnType<typeof propose>>["usage"];
  retained?: boolean;
};
type Trial = {
  id: string;
  name: string;
  created: number;
  head: string;
  input: Input;
  version: string;
  status:
    | "running"
    | "failed"
    | "blocked"
    | "clean"
    | "checked"
    | "awaiting review"
    | "exported"
    | "rejected"
    | "cancelled";
  message: string;
  baseline?: TestReport;
  attempts: Attempt[];
  edits: Edit[];
  review?: string;
  patch?: string;
  paths?: string[];
};
const stamp = (s: Snapshot) => digest([s.key, runtime(s.path).key]);
const errorMessage = (e: unknown) =>
  e instanceof ProjectError
    ? e.message
    : "Trial could not finish. Check the Python environment and local model.";
const results = (r: TestReport) => [
  r.count,
  r.identity,
  r.failed,
  r.skipped,
  r.passed,
  r.failures,
];
function approval(r: Trial) {
  const { status, message, review, ...body } = r;
  return digest(body);
}
export function scan(path = resolve("examples/dispatch")) {
  const s = snapshot(path);
  const py = runtime(s.path);
  return {
    name: s.name,
    path: s.path,
    head: s.head,
    key: stamp(s),
    prefix: s.prefix,
    files: s.files.size,
    sources: s.sources,
    tests: s.tests.length,
    changed: s.changed,
    omitted: s.omitted,
    python: py.version,
    pytest: py.pytest,
  };
}
function inputTree(input: Input) {
  if (input.edits)
    requireProject(
      input.edits.every((e) => safeText(e.before) && safeText(e.after)),
      "Remove credentials or invalid text from the replacements.",
    );
  const s = snapshot(input.path);
  requireProject(
    stamp(s) === input.key,
    "Project or interpreter changed. Scan again to use the current files.",
  );
  requireProject(
    input.scope.every((file) => s.sources.includes(file)),
    "Invalid source selection.",
  );
  requireProject(
    safeText(input.task) && safeText(input.extra),
    "Check the issue and regression test for private or invalid text.",
  );
  if (input.extra.trim()) {
    const dir =
      ["tests/", "test/", "testing/"].find((d) =>
        [...s.files.keys()].some((f) => f.startsWith(d)),
      ) ?? "";
    const name = dir + "test_patchtrial_extra.py";
    requireProject(
      !s.files.has(name),
      "The temporary regression test name is already in use.",
    );
    s.files.set(name, Buffer.from(input.extra));
    s.tests.push(name);
  }
  return s;
}
export class RepositoryLab {
  ws: Workspace;
  generate: typeof propose;
  test: typeof verify;
  active?: { id: string; controller: AbortController };
  constructor(ws: Workspace, generate = propose, test = verify) {
    this.ws = ws;
    this.generate = generate;
    this.test = test;
    ws.queue.db.exec(
      "CREATE TABLE IF NOT EXISTS repo_runs(id TEXT PRIMARY KEY,snapshot TEXT NOT NULL)",
    );
  }
  history() {
    return this.ws.queue.db
      .prepare(
        `SELECT id,json_extract(snapshot,'$.name') name,json_extract(snapshot,'$.created') created,
   json_extract(snapshot,'$.input.task') task,json_extract(snapshot,'$.status') status FROM repo_runs ORDER BY rowid DESC LIMIT 100`,
      )
      .all()
      .map((row) =>
        row.status === "running" && row.id !== this.active?.id
          ? { ...row, status: "failed" }
          : row,
      );
  }
  private save(r: Trial) {
    this.ws.queue.db
      .prepare(
        "INSERT INTO repo_runs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot",
      )
      .run(r.id, JSON.stringify(r));
  }
  detail(id: string): Trial {
    const row = this.ws.queue.db
      .prepare("SELECT snapshot FROM repo_runs WHERE id=?")
      .get(id);
    requireProject(row, "Unknown repository trial.");
    const r: Trial = JSON.parse(String(row.snapshot));
    requireProject(r.id === id, "Invalid trial.");
    if (r.status === "running" && this.active?.id !== id) {
      r.status = "failed";
      r.message =
        "Trial interrupted. Start a fresh run from the current checkout.";
    }
    return r;
  }
  file(path: string, key: string, file: string) {
    const s = snapshot(path);
    requireProject(
      stamp(s) === key && s.sources.includes(file),
      "Invalid or stale Python file selection.",
    );
    return { text: s.files.get(file)!.toString() };
  }
  stop(id: string) {
    requireProject(this.active?.id === id, "Trial is no longer running.");
    this.active.controller.abort();
    return { stopping: true };
  }
  start(input: Input) {
    requireProject(
      input.confirmed === true,
      "Confirm trust in the project before running tests.",
    );
    requireProject(
      !this.ws.active,
      "A trial is already running. Wait for it to finish.",
    );
    const s = inputTree(input);
    requireProject(
      input.mode !== "manual" || input.edits,
      "Provide replacements for manual verification.",
    );
    requireProject(
      input.mode === "manual" || !input.edits,
      "Unexpected replacement data.",
    );
    const r: Trial = {
      id: randomUUID(),
      name: s.name,
      created: Date.now(),
      version: "python-v1",
      head: s.head,
      input,
      status: "running",
      message: "Reproducing the failure",
      attempts: [],
      edits: [],
    };
    this.save(r);
    const controller = new AbortController();
    this.active = { id: r.id, controller };
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(300000),
    ]);
    this.ws.active = this.run(s, r, signal)
      .catch((e) => {
        r.status = controller.signal.aborted ? "cancelled" : "failed";
        r.message = signal.aborted
          ? controller.signal.aborted
            ? "Stopped by operator."
            : "Five-minute budget exhausted."
          : errorMessage(e);
      })
      .finally(() => {
        this.active = undefined;
        this.ws.active = undefined;
        this.save(r);
      });
    return this.detail(r.id);
  }
  private async run(s: Snapshot, r: Trial, signal: AbortSignal) {
    const input = r.input,
      py = runtime(s.path);
    const baseline = await this.test(s.files, py, input.runner, signal);
    signal.throwIfAborted();
    r.baseline = baseline;
    if (baseline.passed) {
      r.status = "clean";
      r.message =
        "The suite passed before any edits. Add a failing regression test to reproduce the issue.";
      return;
    }
    if (input.mode === "check") {
      r.status = "checked";
      r.message = "Failure reproduced. No repair was requested.";
      return;
    }
    let best = baseline,
      state = s,
      feedback = "",
      pinned: string | undefined;
    const assess = async (a: Attempt, edits: Edit[]) => {
      try {
        const all = [...r.edits, ...edits];
        const candidate = applyEdits(s, input.scope, all);
        a.patch = checkedDiff(s, candidate.files, candidate.paths);
        r.message = "Testing " + a.method;
        this.save(r);
        const result = (a.report = await this.test(
          candidate.files,
          py,
          input.runner,
          signal,
        ));
        signal.throwIfAborted();
        requireProject(
          result.identity === baseline.identity &&
            result.count === baseline.count,
          "The test list or skip set changed.",
        );
        requireProject(
          result.failed < best.failed,
          "The number of failures did not improve.",
        );
        best = result;
        state = { ...s, files: candidate.files };
        r.edits = all;
        a.retained = true;
        if (result.passed) {
          r.paths = candidate.paths;
          r.patch = a.patch;
          r.message = "All collected tests passed. Inspect the complete patch.";
          r.status = "awaiting review";
          r.review = approval(r);
        }
      } catch (e) {
        signal.throwIfAborted();
        if (!(e instanceof ProjectError)) throw e;
        a.error = e.message;
        feedback = e.message.slice(-180);
      }
      this.save(r);
    };
    if (input.mode === "manual") {
      const a: Attempt = { method: "Manual edit", context: input.scope };
      r.attempts.push(a);
      await assess(a, input.edits!);
    }
    if (input.mode === "repair") {
      const proposals = new Set<string>();
      for (let i = 0; i < 3 && !best.passed; i++) {
        signal.throwIfAborted();
        const ctx = context(state, input.scope, input.task, best, feedback);
        const a: Attempt = {
          method: "Model attempt " + (i + 1),
          context: ctx.chosen,
        };
        r.attempts.push(a);
        r.message = "Requesting repair " + (i + 1) + " of 3";
        this.save(r);
        let out;
        try {
          out = await this.generate(ctx, signal, pinned);
        } catch {
          signal.throwIfAborted();
          a.error = "Local model request failed. Check Ollama.";
          if (!input.search) throw new ProjectError(a.error);
          break;
        }
        signal.throwIfAborted();
        pinned = out.usage.modelDigest;
        a.usage = out.usage;
        if (out.problem) {
          feedback = a.error = out.problem;
          continue;
        }
        requireProject(
          out.edits.every((e) => ctx.chosen.includes(e.file)),
          "Model selected a file outside its context.",
        );
        const signature = digest([r.edits, out.edits]);
        if (proposals.has(signature)) {
          a.error = "Repeated proposal. Stopped model retries.";
          break;
        }
        proposals.add(signature);
        await assess(a, out.edits);
      }
    }
    if (
      !best.passed &&
      (input.mode === "search" || (input.mode === "repair" && input.search))
    ) {
      const files = context(state, input.scope, input.task, best, "").chosen;
      for (const edit of alternatives(state, files, input.task, best)) {
        if (best.passed) break;
        signal.throwIfAborted();
        const a: Attempt = { method: "Rule-based edit", context: [edit.file] };
        r.attempts.push(a);
        await assess(a, [edit]);
      }
    }
    if (!best.passed) {
      r.status = "blocked";
      r.message =
        "No patch passed the full suite. Inspect attempts or verify your own edit.";
    }
  }
  async decide(id: string, expected: string, accept: boolean) {
    const r = this.detail(id);
    requireProject(!this.ws.active, "A trial is already running.");
    requireProject(
      r.status === "awaiting review" &&
        r.review === expected &&
        approval(r) === expected,
      "Stale or unavailable review.",
    );
    if (!accept) {
      r.status = "rejected";
      r.message = "Rejected without exporting.";
      this.save(r);
      return r;
    }
    const work = this.export(r);
    this.ws.active = work.finally(() => {
      this.ws.active = undefined;
    });
    await this.ws.active;
    return this.detail(id);
  }
  private async export(r: Trial) {
    const s = inputTree(r.input);
    const candidate = applyEdits(s, r.input.scope, r.edits);
    const patch = checkedDiff(s, candidate.files, candidate.paths);
    requireProject(patch === r.patch, "The patch has changed.");
    const py = runtime(s.path);
    const signal = AbortSignal.timeout(130000);
    const baseline = await this.test(s.files, py, r.input.runner, signal);
    const final = await this.test(candidate.files, py, r.input.runner, signal);
    requireProject(
      !baseline.passed &&
        digest(results(baseline)) === digest(results(r.baseline!)) &&
        final.passed &&
        final.identity === baseline.identity &&
        final.count === baseline.count,
      "The baseline or verified suite changed.",
    );
    inputTree(r.input);
    const db = this.ws.queue.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      requireProject(digest(this.detail(r.id)) === digest(r), "Stale review.");
      publishFile(this.ws.queue.root, r.id, patch);
      r.status = "exported";
      r.message = "Saved the reviewed patch locally.";
      this.save(r);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}

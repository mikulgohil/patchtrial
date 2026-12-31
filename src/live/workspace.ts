import {
  digest,
  validate,
  readIssue,
  suite,
  type Issue,
} from "../contracts.ts";
import { decideReview } from "../approval.ts";
import { rawOnly } from "../agentos/replay.ts";
import { builtins, enabled } from "../agentos/registry.ts";
import { blind, review, score, type ReviewRow } from "../agentos/review.ts";
import { check, inspect } from "../judge.ts";
import { boundedJSON, defaults, endpoint, generate } from "../models.ts";
import { Queue, leaseMs, type Lease, type Run } from "../store.ts";
import { work } from "../worker.ts";

function reviewers() {
  const active = enabled();
  return builtins()
    .filter((p) => p.role === "reviewer")
    .map((p) => {
      const current = active.find(
        (a) => a.id === p.id && a.role === "reviewer",
      );
      if (!current) throw Error("Missing active reviewer");
      return current;
    });
}
export const profiles = reviewers();
export const examples = [readIssue("examples/magnitude.json"), ...suite];
export const services = { generate, review };
type Services = typeof services;

export async function models() {
  const names = [defaults.patch, defaults.rewrite];
  try {
    const response = await fetch(endpoint() + "/api/tags", {
      redirect: "error",
      signal: AbortSignal.timeout(2200),
    });
    if (!response.ok) throw Error("Unavailable");
    const tags = await boundedJSON<{
      models: { name: string; digest: string }[];
    }>(response);
    return {
      online: true,
      models: names.map((name) => ({
        name,
        available: tags.models.some(
          (t) => t.name === name && /^[a-f0-9]{64}$/.test(t.digest),
        ),
      })),
    };
  } catch {
    return {
      online: false,
      models: names.map((name) => ({ name, available: false })),
    };
  }
}

// Interactive comparisons use one candidate and no benchmark labels or memory.
// The same three structured reviewers run serially under the normal task lease.
async function compare(q: Queue, lease: Lease, send: Services["review"]) {
  const stop = new AbortController();
  const heartbeat = setInterval(() => {
    try {
      q.renew(lease);
    } catch (e) {
      stop.abort(e);
    }
  }, leaseMs / 3);
  try {
    let r = q.renew(lease);
    const s = r.issue;
    const signal = AbortSignal.any([
      stop.signal,
      AbortSignal.timeout(Math.max(1, r.deadline - q.now())),
    ]);
    if (
      digest(r.comparison!.profiles) !== digest(profiles.map((p) => p.digest))
    )
      throw Error("Reviewer versions changed. Start a new comparison.");
    for (const p of profiles.slice(r.comparison!.responses.length)) {
      signal.throwIfAborted();
      if (!reviewers().some((active) => active.digest === p.digest))
        throw Error("Reviewer versions changed. Restart the workspace.");
      q.reserve(lease, p.id);
      const pinned = r.comparison!.responses[0]?.modelDigest;
      const raw = rawOnly(await send(s, s.original, p, r.id, signal, pinned));
      signal.throwIfAborted();
      if (
        raw.model !== defaults.rewrite ||
        (pinned && raw.modelDigest !== pinned) ||
        raw.profileId !== p.id ||
        raw.promptHash !== digest(blind(s, s.original, p)) ||
        raw.profileDigest !== p.digest ||
        raw.caseId !== r.id
      )
        throw Error("Review identity mismatch");
      r = q.update(
        lease,
        "prediction",
        (x) => {
          x.comparison!.responses.push(raw);
        },
        p.id,
      );
    }
    const responses = r.comparison!.responses;
    if (responses.length !== profiles.length)
      throw Error("Incomplete predictions");
    const seal = digest({ s, responses });
    if (!r.comparison!.seal)
      q.update(lease, "sealed", (x) => {
        x.comparison!.seal = seal;
      });
    else if (r.comparison!.seal !== seal) throw Error("Review seal mismatch");
    const checks = await inspect(s, s.original);
    const audit = await check(s, s.original, s.audit);
    const rows: ReviewRow[] = [];
    for (const raw of responses) rows.push(await score(raw, s, s.original));
    return q.update(lease, "verified", (x) => {
      Object.assign(x.comparison!, { checks, audit, rows });
      x.status = "reviewed";
      x.reason =
        checks.clean && !audit.first
          ? "The function passed all supplied checks."
          : "Independent checks found a failure.";
    });
  } catch (e) {
    return q.update(lease, "failed", (x) => {
      x.status = "failed";
      x.reason =
        e instanceof Error && e.message !== "fetch failed"
          ? e.message
          : "Local model unavailable.";
    });
  } finally {
    clearInterval(heartbeat);
  }
}

// Match different bodies only when the contract, profiles and model environment agree.
function groupKey(run: Run) {
  if (run.status !== "reviewed" || !run.comparison?.rows) return;
  const { original, ...contract } = run.issue;
  const reviewers = run.comparison.rows.map(
    ({ profileDigest, modelDigest, runtime }) => ({
      profileDigest,
      modelDigest,
      runtime,
    }),
  );
  return digest({ contract, reviewers });
}

export class Workspace {
  queue: Queue;
  providers: Services;
  active?: Promise<void>;
  constructor(queue: Queue, providers = services) {
    this.queue = queue;
    this.providers = providers;
  }
  private load(id: string) {
    const run = this.queue.get(id);
    if (run.batch) throw Error("Not a workspace run");
    return run;
  }
  history() {
    return this.queue.db
      .prepare(
        `SELECT id,status,json_extract(snapshot,'$.issue.title') title,
      json_extract(snapshot,'$.created') created,json_type(snapshot,'$.comparison') IS NOT NULL comparison,
      json_extract(snapshot,'$.reserved') calls,
      CASE WHEN status='reviewed' THEN json_extract(snapshot,'$.comparison.checks.clean')
      AND json_type(snapshot,'$.comparison.audit.first') IS NULL END passed FROM runs WHERE batch IS NULL ORDER BY rowid DESC LIMIT 100`,
      )
      .all();
  }
  detail(id: string) {
    const stored = this.load(id);
    const { pending, comparison, ...run } = stored;
    const group = groupKey(stored);
    let other: string | undefined;
    if (group) {
      const recent = this.queue.db
        .prepare(
          `SELECT snapshot FROM runs WHERE batch IS NULL AND status='reviewed' AND id<>?
    ORDER BY rowid DESC LIMIT 100`,
        )
        .iterate(id);
      for (const row of recent) {
        const candidate: Run = JSON.parse(String(row.snapshot));
        if (
          candidate.issue.original !== run.issue.original &&
          groupKey(candidate) === group
        ) {
          other = candidate.id;
          break;
        }
      }
    }
    return {
      ...run,
      comparison: comparison
        ? {
            ...comparison,
            group,
            other,
            responses: undefined,
            received: comparison.responses.length,
          }
        : undefined,
      events: this.queue.events(id),
      canResume:
        run.status === "queued" ||
        (run.status === "running" && run.expires <= this.queue.now()),
    };
  }
  start(input: Issue, mode: "repair" | "review") {
    if (this.active)
      throw Error("A trial is already running. Wait for it to finish.");
    const issue = validate(input);
    if (mode === "review") {
      for (const p of profiles) blind(issue, issue.original, p);
    }
    const id =
      mode === "review"
        ? this.queue.submitReview(
            issue,
            profiles.map((p) => p.digest),
          )
        : this.queue.submit(issue);
    return this.resume(id);
  }
  resume(id: string) {
    if (this.active)
      throw Error("A trial is already running. Wait for it to finish.");
    const r = this.load(id);
    const lease = this.queue.claim(null, id);
    if (!lease) throw Error("Run already claimed or finished");
    const task = r.comparison
      ? compare(this.queue, lease, this.providers.review)
      : work(this.queue, lease, this.providers.generate);
    this.active = task
      .then(
        () => {},
        () => {
          /* A lost lease cannot record a result. Reload its current owner. */
        },
      )
      .finally(() => {
        this.active = undefined;
      });
    return this.detail(id);
  }
  async decide(id: string, expected: string, approve: boolean) {
    const run = this.load(id);
    if (run.comparison) throw Error("A blind review cannot authorize a patch");
    await decideReview(this.queue, id, expected, approve);
    return this.detail(id);
  }
}

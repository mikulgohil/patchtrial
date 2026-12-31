import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import {
  digest,
  suite,
  suiteVersion,
  validate,
  type Issue,
} from "./contracts.ts";
import {
  policyVersion,
  type Attempt,
  type Decision,
  type Plan,
  type Policy,
} from "./policy.ts";
import type { inspect, Verdict } from "./judge.ts";
import type { Raw, ReviewRow } from "./agentos/review.ts";
import type { ResponseLog } from "./models.ts";

export type Status =
  | "queued"
  | "running"
  | "awaiting review"
  | "blocked"
  | "failed"
  | "rejected"
  | "exported"
  | "reviewed";
export type Run = {
  id: string;
  batch: string | null;
  issue: Issue;
  status: Status;
  reason: string;
  fence: number;
  expires: number;
  deadline: number;
  reserved: number;
  pending?: ResponseLog;
  comparison?: {
    profiles: string[];
    responses: Raw[];
    seal?: string;
    rows?: ReviewRow[];
    checks?: Awaited<ReturnType<typeof inspect>>;
    audit?: Verdict;
  };
  attempts: Attempt[];
  plans?: Partial<Record<Policy, Plan>>;
  decision?: Decision;
  review?: string;
  version: string;
  created: number;
};
export type Lease = { id: string; fence: number };
export const leaseMs = 15000;
const version = suiteVersion + "/" + policyVersion;
export function ensureDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw Error("Expected a local directory");
}

export class Queue {
  db: DatabaseSync;
  now: () => number;
  root: string;
  constructor(root = ".patchtrial", now = Date.now) {
    this.now = now;
    this.root = root;
    ensureDirectory(root);
    const path = join(root, "queue.db");
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && !info.isFile()) throw Error("Unsafe database file");
    this.db = new DatabaseSync(path, { timeout: 5000 });
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    this.transaction(() => {
      const v = this.db.prepare("PRAGMA user_version").get()!.user_version;
      if (v === 0)
        this.db.exec(`
     CREATE TABLE runs(id TEXT PRIMARY KEY, batch TEXT, status TEXT NOT NULL, expires INTEGER NOT NULL, snapshot TEXT NOT NULL);
     CREATE TABLE events(seq INTEGER PRIMARY KEY, run TEXT REFERENCES runs(id), at INTEGER, fence INTEGER, kind TEXT, detail TEXT);
     CREATE INDEX history ON events(run,seq);
     CREATE TRIGGER immutable_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'append only'); END;
     CREATE TRIGGER immutable_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'append only'); END;
     PRAGMA user_version=1;`);
      else if (v !== 1) throw Error("Unsupported database version");
    });
  }
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  private save(r: Run, event: string, detail: string = "") {
    this.db
      .prepare(
        `INSERT INTO runs VALUES(?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET status=excluded.status,expires=excluded.expires,snapshot=excluded.snapshot`,
      )
      .run(r.id, r.batch, r.status, r.expires, JSON.stringify(r));
    if (event)
      this.db
        .prepare(
          "INSERT INTO events(run,at,fence,kind,detail) VALUES(?,?,?,?,?)",
        )
        .run(r.id, this.now(), r.fence, event, detail);
    return r;
  }
  private add(issue: Issue, batch: string | null, profiles?: string[]) {
    return this.save(
      {
        id: randomUUID(),
        ...(profiles ? { comparison: { profiles, responses: [] } } : {}),
        issue: validate(issue),
        batch,
        status: "queued",
        reason: "",
        fence: 0,
        expires: 0,
        deadline: 0,
        reserved: 0,
        attempts: [],
        version,
        created: this.now(),
      },
      "queued",
      issue.id,
    ).id;
  }
  submit(issue: Issue) {
    return this.transaction(() => this.add(issue, null));
  }
  submitReview(issue: Issue, profiles: string[]) {
    return this.transaction(() => this.add(issue, null, profiles));
  }
  schedule() {
    const batch = randomUUID();
    return this.transaction(() => {
      for (const s of suite) this.add(s, batch);
      return batch;
    });
  }
  get(id: string): Run {
    const data = this.db
      .prepare("SELECT snapshot FROM runs WHERE id=?")
      .get(id);
    if (!data) throw Error("Unknown run");
    const r: Run = JSON.parse(String(data.snapshot));
    if (r.id !== id || r.version !== version)
      throw Error("Run identity or version mismatch");
    validate(r.issue);
    return r;
  }
  events(id: string) {
    return this.db
      .prepare("SELECT * FROM events WHERE run=? ORDER BY seq")
      .all(id);
  }
  list(batch?: string) {
    return this.db
      .prepare(
        "SELECT id FROM runs WHERE (? IS NULL OR batch=?) ORDER BY rowid",
      )
      .all(batch ?? null, batch ?? null)
      .map((row) => this.get(String(row.id)));
  }
  claim(
    batch: string | null = null,
    target: string | null = null,
  ): Lease | null {
    return this.transaction(() => {
      const item = this.db
        .prepare(
          `SELECT id FROM runs WHERE batch IS ? AND (? IS NULL OR id=?) AND
       (status='queued' OR (status='running' AND expires<=?)) ORDER BY rowid LIMIT 1`,
        )
        .get(batch, target, target, this.now());
      if (!item) return null;
      const r = this.get(String(item.id));
      r.status = "running";
      r.fence++;
      r.expires = this.now() + leaseMs;
      r.deadline ||= this.now() + 300000;
      this.save(r, r.fence === 1 ? "claimed" : "recovered");
      return { id: r.id, fence: r.fence };
    });
  }
  // Always read the current snapshot under the write lock. A returning worker
  // never gets to submit a whole stale snapshot from memory.
  update(lease: Lease, event: string, mutate: (r: Run) => void, detail = "") {
    return this.transaction(() => {
      const r = this.get(lease.id);
      if (
        r.status !== "running" ||
        r.fence !== lease.fence ||
        r.expires <= this.now()
      )
        throw Error("Lost lease");
      mutate(r);
      if ((r.status as Status) !== "failed" && r.deadline <= this.now())
        throw Error("Run deadline exceeded");
      r.expires = r.status === "running" ? this.now() + leaseMs : 0;
      return this.save(r, event, detail);
    });
  }
  renew(lease: Lease) {
    return this.update(lease, "", () => {});
  }
  reserve(lease: Lease, stage: string) {
    return this.update(
      lease,
      "reserved",
      (r) => {
        if (r.pending || r.reserved >= 3)
          throw Error("Generation budget exhausted");
        if (r.batch) {
          const used = this.db
            .prepare(
              "SELECT sum(json_extract(snapshot,'$.reserved')) AS n FROM runs WHERE batch=?",
            )
            .get(r.batch);
          if (Number(used!.n) >= 36) throw Error("Benchmark budget exhausted");
        }
        r.reserved++;
      },
      stage,
    );
  }
  // Operator decisions use a separate compare-and-swap, including the final
  // worker fence and the entire reviewed snapshot. Never grant a worker approval.
  review(snapshot: Run, expected: string, write?: () => void) {
    return this.transaction(() => {
      const r = this.get(snapshot.id);
      if (
        !expected ||
        r.review !== expected ||
        r.status !== "awaiting review" ||
        digest(r) !== digest(snapshot)
      )
        throw Error("Stale or unavailable review");
      if (write) write();
      r.status = write ? "exported" : "rejected";
      r.fence++;
      r.reason = write ? "Operator approved local export" : "Operator rejected";
      return this.save(r, r.status, expected);
    });
  }
}

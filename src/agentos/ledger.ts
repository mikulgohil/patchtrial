// Fenced single-writer session for checkpointing an ordered, finite experiment.
import { Queue, leaseMs } from "../store.ts";
import { digest } from "../contracts.ts";

export class Ledger {
  q: Queue;
  key: string;
  fence: number = 0;
  clock: () => number;
  constructor(q: Queue, key: string, manifest: object) {
    this.q = q;
    this.key = key;
    this.clock = q.now;
    q.db.exec(`CREATE TABLE IF NOT EXISTS experiments(
     id TEXT PRIMARY KEY, manifest TEXT NOT NULL, fence INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL DEFAULT 0);
     CREATE TABLE IF NOT EXISTS steps(
      seq INTEGER PRIMARY KEY, experiment TEXT REFERENCES experiments(id), fence INTEGER, at INTEGER, kind TEXT, label TEXT, value TEXT);
     CREATE INDEX IF NOT EXISTS byExperiment ON steps(experiment,seq);
     CREATE TRIGGER IF NOT EXISTS fixed_step BEFORE UPDATE ON steps BEGIN SELECT RAISE(ABORT,'append only'); END;
     CREATE TRIGGER IF NOT EXISTS keep_step BEFORE DELETE ON steps BEGIN SELECT RAISE(ABORT,'append only'); END;`);
    q.db
      .prepare("INSERT OR IGNORE INTO experiments(id,manifest) VALUES(?,?)")
      .run(key, JSON.stringify(manifest));
    const stored = q.db
      .prepare("SELECT manifest FROM experiments WHERE id=?")
      .get(key)!;
    if (digest(JSON.parse(String(stored.manifest))) !== digest(manifest))
      throw Error("Experiment changed");
  }
  claim() {
    if (this.fence !== 0) throw Error("Use a fresh lease holder");
    const now = this.clock();
    const row = this.q.db
      .prepare(
        "UPDATE experiments SET fence=fence+1,expires=? WHERE id=? AND expires<=? RETURNING fence",
      )
      .get(now + leaseMs, this.key, now);
    if (!row) throw Error("Experiment already leased");
    this.fence = Number(row.fence);
  }
  renew(done = false) {
    const now = this.clock();
    if (
      !this.q.db
        .prepare(
          "UPDATE experiments SET expires=? WHERE id=? AND fence=? AND expires>?",
        )
        .run(done ? 0 : now + leaseMs, this.key, this.fence, now).changes
    )
      throw Error("Lost experiment lease");
  }
  append(kind: string, label: string, value: unknown) {
    const now = this.clock();
    const op = this.q.db
      .prepare(`INSERT INTO steps(experiment,fence,at,kind,label,value)
    SELECT id,fence,?,?,?,? FROM experiments WHERE id=? AND fence=? AND expires>?`);
    if (
      !op.run(
        now,
        kind,
        label,
        JSON.stringify(value),
        this.key,
        this.fence,
        now,
      ).changes
    )
      throw Error("Lost experiment lease");
  }
  history() {
    return this.q.db
      .prepare(
        "SELECT seq,at,kind,label,value FROM steps WHERE experiment=? ORDER BY seq",
      )
      .all(this.key)
      .map((e) => ({
        seq: Number(e.seq),
        at: Number(e.at),
        kind: String(e.kind),
        label: String(e.label),
        value: JSON.parse(String(e.value)),
      }));
  }
  async withLease<T>(fn: (signal: AbortSignal) => Promise<T>) {
    this.claim();
    const abort = new AbortController();
    const heartbeat = setInterval(() => {
      try {
        this.renew();
      } catch (e) {
        abort.abort(e);
      }
    }, leaseMs / 3);
    try {
      return await fn(abort.signal);
    } finally {
      clearInterval(heartbeat);
      this.renew(true);
    }
  }
}

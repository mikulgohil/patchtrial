import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  linkSync,
  unlinkSync,
  lstatSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { digest, source, type Issue } from "./contracts.ts";
import { approvalDigest, reconstruct } from "./policy.ts";
import { ensureDirectory, type Queue } from "./store.ts";

export function checkedPatch(s: Issue, body: string) {
  const before = source(s, s.original),
    after = source(s, body);
  if (before === after) throw Error("No changes to export");
  const lines = (t: string) => t.slice(0, -1).split("\n");
  const a = lines(before),
    b = lines(after);
  const patch = [
    "diff --git a/solve.js b/solve.js",
    "--- a/solve.js",
    "+++ b/solve.js",
    "@@ -1," + a.length + " +1," + b.length + " @@",
    ...a.map((x) => "-" + x),
    ...b.map((x) => "+" + x),
    "",
  ].join("\n");
  const cwd = mkdtempSync(join(tmpdir(), "patchtrial-"));
  try {
    const path = join(cwd, "solve.js");
    writeFileSync(path, before);
    const apply = (args: string[]) =>
      execFileSync("git", ["apply", "--whitespace=nowarn", ...args, "-"], {
        input: patch,
        timeout: 5000,
        cwd,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          HOME: cwd,
          GIT_CEILING_DIRECTORIES: tmpdir(),
        },
      });
    apply(["--check"]);
    apply([]);
    if (readFileSync(path, "utf8") !== after)
      throw Error("Export bytes changed");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  return patch;
}
// Atomic create-only link. A crash after publication but before SQLite commit
// can be reconciled by approving the same exact bytes again.
export function publishFile(root: string, id: string, patch: string) {
  if (!/^[a-f0-9-]{32,64}$/.test(id)) throw Error("Unsafe run ID");
  ensureDirectory(root);
  const dir = join(root, "exports");
  ensureDirectory(dir);
  const path = join(dir, id + ".patch");
  const temp = join(dir, randomUUID() + ".tmp");
  writeFileSync(temp, patch, { flag: "wx", mode: 0o600, flush: true });
  try {
    try {
      linkSync(temp, path);
    } catch (e) {
      if (
        (e as NodeJS.ErrnoException).code !== "EEXIST" ||
        !lstatSync(path).isFile() ||
        readFileSync(path, "utf8") !== patch
      )
        throw Error("Refusing to overwrite export");
    }
  } finally {
    unlinkSync(temp);
  }
  return path;
}
export async function decideReview(
  q: Queue,
  id: string,
  expected: string,
  approve: boolean,
) {
  const r = q.get(id);
  if (
    !expected ||
    r.review !== expected ||
    r.status !== "awaiting review" ||
    !r.decision
  )
    throw Error("Stale or unavailable review");
  if (!approve) {
    q.review(r, expected);
    return "Rejected";
  }
  const { attempts, plans, decision } = await reconstruct(
    r.issue,
    r.attempts,
    !!r.batch,
  );
  if (
    digest([r.attempts, r.plans, r.decision]) !==
      digest([attempts, plans, decision]) ||
    approvalDigest(r.issue, attempts, decision) !== expected
  )
    throw Error("Stale or changed evidence");
  const chosen = attempts.find((a) => a.stage === decision.selected)!;
  const patch = checkedPatch(r.issue, chosen.body);
  let path = "";
  q.review(r, expected, () => {
    path = publishFile(q.root, id, patch);
  });
  return path;
}

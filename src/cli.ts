import { readFileSync, writeFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { readIssue } from "./contracts.ts";
import { Queue, type Run } from "./store.ts";
import { work } from "./worker.ts";
import { collect, replay, report, saveBundle } from "./evidence.ts";
import { decideReview } from "./approval.ts";
import { build, serve } from "./explorer.ts";
import { agents, enabled } from "./agentos/registry.ts";
import { prepare, runComparison } from "./agentos/experiment.ts";
import { compile, replayReview, reportReview } from "./agentos/replay.ts";
import { teamDecision, teamDemo, replayTeam } from "./agentos/workflow.ts";
import { verifyWalkthrough } from "./walkthrough.ts";

const print = (data: unknown) => console.log(JSON.stringify(data, null, 2));
const brief = (r: Run) => ({
  id: r.id,
  task: r.issue.id,
  batch: r.batch,
  status: r.status,
  reason: r.reason,
  reserved: r.reserved,
  attempts: r.attempts.length,
  review: r.review,
});
const help = `PatchTrial · Node 24
  replay | build | serve [port]
  submit <contract.json> | worker --once | list | inspect <id>
  approve <id> <digest> | reject <id> <digest>
  benchmark [--resume <batch>]
  agents list | import | revise | compare | activate
  reviewers benchmark [--reviewer <id>] | replay
  team demo [--memory] [--reviewer <id>] | resume <id> | inspect <id>
  team approve <id> <digest> | reject <id> <digest>`;
function compareFile(path: string, content: string) {
  if (readFileSync(path, "utf8") !== content)
    throw Error("Generated report drift: " + path);
}
async function replayReviewers() {
  const b = await replayReview();
  compareFile("evidence/reviewers-v1/RESULTS.md", reportReview(b));
  console.log(reportReview(b));
}
async function main([command, ...args]: string[]) {
  const [a, b, c] = args;
  if (!command || command === "--help") return console.log(help);
  if (command === "agents") return agents(args);
  if (command === "build") return build();
  if (command === "serve") return serve(Number(a ?? 4183));
  if (command === "replay") {
    const bundle = await replay();
    compareFile("evidence/RESULTS.md", report(bundle));
    console.log(report(bundle));
    await verifyWalkthrough();
    await replayReviewers();
    await replayTeam();
    return console.log(
      "Verified patch trials, walkthrough, blind comparison and both team traces.",
    );
  }
  if (command === "reviewers" && a === "replay") {
    if (!b) return replayReviewers();
    if (!/^[0-9a-f]{64}$/.test(b)) throw Error("Expected local manifest ID");
    const result = await replayReview(join(".patchtrial", b + ".json"), true);
    if (result.manifest.id !== b) throw Error("Unexpected manifest");
    return console.log(reportReview(result));
  }
  if (command === "team" && a === "replay")
    return print((await replayTeam()).runs.map((r) => r.decision));
  const q = new Queue();
  try {
    if (command === "submit" && a)
      return print(brief(q.get(q.submit(readIssue(a)))));
    if (command === "list") return print(q.list().map(brief));
    if (command === "inspect" && a)
      return print({ ...q.get(a), events: q.events(a) });
    if ((command === "approve" || command === "reject") && args.length === 2)
      return print(await decideReview(q, a, b, command === "approve"));
    if (command === "worker" && a === "--once") {
      const lease = q.claim();
      if (!lease) return console.log("No queued or expired runs.");
      const r = await work(q, lease);
      if (r.status === "failed") process.exitCode = 1;
      return print(brief(r));
    }
    if (command === "benchmark" && (!a || (a === "--resume" && b))) {
      const batch = b ?? q.schedule();
      if (!/^[a-f0-9-]{36}$/.test(batch)) throw Error("Invalid batch ID");
      if (!q.list(batch).length) throw Error("Unknown collection");
      console.log("Local inference · batch " + batch);
      let lease;
      while ((lease = q.claim(batch))) {
        const r = await work(q, lease);
        print(brief(r));
        if (r.status === "failed") break;
      }
      const runs = q.list(batch);
      const incomplete = runs.filter(
        (r) => !r.decision || r.reserved !== r.attempts.length,
      );
      if (incomplete.length) {
        print(runs.map(brief));
        throw Error(
          "Partial collection: " +
            incomplete.length +
            " incomplete. No headline score.",
        );
      }
      const path = join(q.root, batch + ".json");
      const result = await collect(runs);
      try {
        saveBundle(path, result);
      } catch (e) {
        if (
          (e as NodeJS.ErrnoException).code !== "EEXIST" ||
          !lstatSync(path).isFile() ||
          (await replay(path)).hash !== result.hash
        )
          throw e;
      }
      return console.log(report(result), path);
    }
    if (command === "reviewers" && a === "benchmark") {
      console.log("Checking controls and freezing local reviewer requests…");
      if (b && (b !== "--reviewer" || !c))
        throw Error("Use reviewers benchmark [--reviewer <id>]");
      const alternative = c
        ? enabled(q.root).find((p) => p.id === c)
        : undefined;
      if (c && !alternative) throw Error("Reviewer unavailable");
      const trial = await prepare(alternative);
      const result = await compile(trial, await runComparison(q, trial));
      const path = join(q.root, trial.manifest.id + ".json");
      const bytes = JSON.stringify(result, null, 2) + "\n";
      try {
        writeFileSync(path, bytes, { flag: "wx" });
      } catch (e) {
        if (
          (e as NodeJS.ErrnoException).code !== "EEXIST" ||
          !lstatSync(path).isFile() ||
          readFileSync(path, "utf8") !== bytes
        )
          throw e;
      }
      if (result.partial) process.exitCode = 1;
      return console.log(reportReview(result), path);
    }
    if (command === "team") {
      if (a === "inspect" && b)
        return print(
          q.db
            .prepare("SELECT * FROM steps WHERE experiment=? ORDER BY seq")
            .all(b),
        );
      if (["approve", "reject"].includes(a) && args.length === 3)
        return print(await teamDecision(q, b, c, a === "approve"));
      if (a === "resume" && b)
        return print(await teamDemo(q, false, undefined, b));
      if (a === "demo") {
        const i = args.indexOf("--reviewer");
        if (i >= 0 && !args[i + 1]) throw Error("Specify a reviewer ID");
        return print(
          await teamDemo(
            q,
            args.includes("--memory"),
            i >= 0 ? args[i + 1] : undefined,
          ),
        );
      }
    }
    throw Error(help);
  } finally {
    q.db.close();
  }
}
try {
  await main(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof Error ? e.message : "Trial failed");
  process.exitCode = 1;
}
